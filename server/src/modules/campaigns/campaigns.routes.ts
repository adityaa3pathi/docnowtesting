/**
 * P14 routes.
 * - /api/admin/push-campaigns: SUPER_ADMIN only; every write lands in AdminAuditLog.
 * - /api/notifications: the signed-in person's offer/update switches and campaign-open reports.
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../db';
import { authMiddleware, AuthRequest } from '../../middleware/auth';
import { requireSuperAdmin } from '../../middleware/adminAuth';
import { rateLimiter } from '../../middleware/rateLimiter';
import { getClientIP } from '../../utils/adminHelpers';
import { AudienceError } from './campaigns.audience';
import { campaignSettings, FIXED_LINKS, LinkError, saveCampaignSettings } from './campaigns.config';
import { consentSchema, getConsent, saveConsent } from './campaigns.consent';
import { campaignCities } from './campaigns.facts';
import { markOpened } from './campaigns.receipts';
import {
    CampaignError, campaignDetail, cancelCampaign, copyCampaign, countAudience, createDraft, deleteDraft, deleteSavedAudience,
    draftEditSchema, draftSchema, listCampaigns, listSavedAudiences, saveAudience, savedAudienceSchema, scheduleCampaign,
    scheduleSchema, sendTest, updateDraft,
} from './campaigns.service';

export const pushCampaignAdminRoutes = Router();
export const notificationRoutes = Router();

const admin = [authMiddleware, requireSuperAdmin, rateLimiter(120, 60, 'push_campaign_admin')] as const;

function fail(res: Response, e: unknown) {
    if (e instanceof CampaignError) return res.status(e.status).json({ error: e.message, ...(e.extra ?? {}) });
    if (e instanceof AudienceError || e instanceof LinkError) return res.status(e.status).json({ error: e.message });
    if (e instanceof z.ZodError) return res.status(400).json({ error: e.issues[0]?.message ?? 'Invalid input' });
    if ((e as { status?: number })?.status === 400) return res.status(400).json({ error: (e as Error).message });
    console.error('[PushCampaigns] request failed:', e);
    return res.status(500).json({ error: 'Internal Server Error' });
}

async function audit(req: AuthRequest, action: string, targetId: string, newValue: object, oldValue?: object) {
    await prisma.adminAuditLog.create({
        data: {
            adminId: req.adminId!, adminName: req.adminName || 'Admin', action, entity: 'PushCampaign', targetId,
            oldValue: oldValue as object | undefined, newValue: newValue as object, ipAddress: getClientIP(req),
            isDestructive: action === 'PUSH_CAMPAIGN_SCHEDULE',
        },
    });
}

const idParam = z.string().uuid();
function id(req: AuthRequest, res: Response): string | null {
    const p = idParam.safeParse(req.params.id);
    if (!p.success) { res.status(404).json({ error: 'Not found' }); return null; }
    return p.data;
}
const textOf = (c: { name: string; kind: string; title: string; body: string; link: string; audience: unknown; expiresAt: Date }) =>
    ({ name: c.name, kind: c.kind, title: c.title, body: c.body, link: c.link, audience: c.audience, expiresAt: c.expiresAt });

// ── Reference data for the composer ──
pushCampaignAdminRoutes.get('/options', ...admin, async (_req: AuthRequest, res: Response) => {
    try {
        const [settings, cities, promos, camps] = await Promise.all([
            campaignSettings(),
            campaignCities(),
            // For the "has not used promo code X" and "came from camp X" pickers.
            prisma.promoCode.findMany({ select: { id: true, code: true, isActive: true }, orderBy: { createdAt: 'desc' }, take: 200 }),
            prisma.camp.findMany({ select: { id: true, name: true, city: true, startDate: true }, orderBy: { startDate: 'desc' }, take: 200 }),
        ]);
        res.json({ links: FIXED_LINKS, settings, cities, promos, camps });
    } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.put('/settings', ...admin, rateLimiter(20, 3600, 'push_campaign_settings'), async (req: AuthRequest, res: Response) => {
    try {
        const before = await campaignSettings();
        const saved = await saveCampaignSettings(req.body, req.adminId!);
        await audit(req, 'PUSH_CAMPAIGN_SETTINGS_UPDATE', 'push_campaigns', saved, before);
        res.json(saved);
    } catch (e) { fail(res, e); }
});

/** Live count for the builder: { matching, withApp, reachable }. */
pushCampaignAdminRoutes.post('/audience-count', ...admin, rateLimiter(60, 60, 'push_campaign_count'), async (req: AuthRequest, res: Response) => {
    const body = z.object({ kind: z.enum(['PROMOTIONAL', 'SERVICE']), audience: z.unknown() }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'Pick the kind of message' });
    try { res.json(await countAudience(body.data.kind, body.data.audience)); } catch (e) { fail(res, e); }
});

// ── Saved audiences ──
pushCampaignAdminRoutes.get('/audiences', ...admin, async (_req: AuthRequest, res: Response) => {
    try { res.json({ audiences: await listSavedAudiences() }); } catch (e) { fail(res, e); }
});
pushCampaignAdminRoutes.post('/audiences', ...admin, async (req: AuthRequest, res: Response) => {
    const body = savedAudienceSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: body.error.issues[0]?.message ?? 'Name the audience' });
    try {
        const saved = await saveAudience(body.data, req.adminId!);
        await audit(req, 'PUSH_AUDIENCE_SAVE', saved.id, { name: saved.name, filters: saved.filters });
        res.status(201).json(saved);
    } catch (e) { fail(res, e); }
});
pushCampaignAdminRoutes.delete('/audiences/:id', ...admin, async (req: AuthRequest, res: Response) => {
    const aid = id(req, res);
    if (!aid) return;
    try {
        await deleteSavedAudience(aid);
        await audit(req, 'PUSH_AUDIENCE_DELETE', aid, {});
        res.status(204).end();
    } catch (e) { fail(res, e); }
});

// ── Campaigns ──
pushCampaignAdminRoutes.get('/', ...admin, async (req: AuthRequest, res: Response) => {
    const q = z.object({
        status: z.enum(['DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED', 'FAILED']).optional(),
        cursor: z.string().uuid().optional(),
    }).safeParse(req.query);
    if (!q.success) return res.status(400).json({ error: 'Unknown filter' });
    try { res.json(await listCampaigns(q.data)); } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.post('/', ...admin, rateLimiter(30, 3600, 'push_campaign_create'), async (req: AuthRequest, res: Response) => {
    const body = draftSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: body.error.issues[0]?.message ?? 'Check the campaign' });
    try {
        const c = await createDraft(body.data, req.adminId!);
        await audit(req, 'PUSH_CAMPAIGN_CREATE', c.id, textOf(c));
        res.status(201).json(c);
    } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.get('/:id', ...admin, async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    try { res.json(await campaignDetail(cid)); } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.put('/:id', ...admin, async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    const body = draftEditSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: body.error.issues[0]?.message ?? 'Check the campaign' });
    try {
        const before = await campaignDetail(cid);
        const c = await updateDraft(cid, body.data);
        await audit(req, 'PUSH_CAMPAIGN_UPDATE', cid, textOf(c), textOf(before));
        res.json(c);
    } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.delete('/:id', ...admin, async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    try {
        await deleteDraft(cid);
        await audit(req, 'PUSH_CAMPAIGN_DELETE', cid, {});
        res.status(204).end();
    } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.post('/:id/test', ...admin, rateLimiter(10, 600, 'push_campaign_test'), async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    try {
        const r = await sendTest(cid, req.adminId!);
        await audit(req, 'PUSH_CAMPAIGN_TEST', cid, r);
        res.json(r);
    } catch (e) { fail(res, e); }
});

/** Schedule for a time, or send now (no `scheduledFor`). Needs `confirmCount` = the count shown. */
pushCampaignAdminRoutes.post('/:id/schedule', ...admin, rateLimiter(20, 3600, 'push_campaign_schedule'), async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    const body = scheduleSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'Confirm the number of people' });
    try {
        const r = await scheduleCampaign(cid, body.data, req.adminId!);
        await audit(req, 'PUSH_CAMPAIGN_SCHEDULE', cid, { ...textOf(r.campaign), scheduledFor: r.campaign.scheduledFor, startsAt: r.startsAt, count: r.count });
        res.json(r);
    } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.post('/:id/cancel', ...admin, async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    try {
        const r = await cancelCampaign(cid, req.adminId!);
        await audit(req, 'PUSH_CAMPAIGN_CANCEL', cid, r);
        res.json(r);
    } catch (e) { fail(res, e); }
});

pushCampaignAdminRoutes.post('/:id/copy', ...admin, async (req: AuthRequest, res: Response) => {
    const cid = id(req, res);
    if (!cid) return;
    try {
        const c = await copyCampaign(cid, req.adminId!);
        await audit(req, 'PUSH_CAMPAIGN_COPY', c.id, { from: cid, ...textOf(c) });
        res.status(201).json(c);
    } catch (e) { fail(res, e); }
});

// ── The person's own switches and opens ──
notificationRoutes.get('/preferences', authMiddleware, async (req: AuthRequest, res: Response) => {
    try { res.json(await getConsent(req.userId!)); } catch (e) { fail(res, e); }
});

notificationRoutes.put('/preferences', authMiddleware, rateLimiter(30, 60, 'notification_consent'), async (req: AuthRequest, res: Response) => {
    const body = consentSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: body.error.issues[0]?.message ?? 'Unknown setting' });
    try { res.json(await saveConsent(req.userId!, body.data)); } catch (e) { fail(res, e); }
});

notificationRoutes.post('/opened', authMiddleware, rateLimiter(60, 60, 'notification_opened'), async (req: AuthRequest, res: Response) => {
    const body = z.object({ deliveryId: z.string().uuid() }).strict().safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'Unknown notification' });
    // Same answer whether or not it was theirs, so ids can't be probed.
    try { await markOpened(req.userId!, body.data.deliveryId); res.status(204).end(); } catch (e) { fail(res, e); }
});
