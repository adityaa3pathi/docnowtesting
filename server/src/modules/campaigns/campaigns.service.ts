/**
 * P14 campaign lifecycle for the super-admin API: DRAFT → SCHEDULED → SENDING → SENT | CANCELLED | FAILED.
 * Any super admin may send (no second approver, Aditya 2026-12-02); routes audit every write.
 *
 * Safety rules (roadmap P14 rule 4): text is locked once it leaves DRAFT; the current text must have
 * been sent to the admin's own phone first; scheduling needs the reachable count the admin was shown
 * (`confirmCount`), recounted here; cancel stops between batches.
 */
import { Prisma, PrismaClient, PushCampaign } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db';
import { ExpoSend, deliverPush, sendViaExpo } from '../../services/expoPush';
import { Audience, AudienceError, audienceSchema, CampaignKind, countSql, validateAudience } from './campaigns.audience';
import { campaignSettings, checkLink, inQuietHours, linkSchema, minAppCode, quietHoursEnd } from './campaigns.config';
import { campaignMessage } from './campaigns.sender';

export class CampaignError extends Error {
    constructor(message: string, public status = 400, public extra?: object) {
        super(message);
    }
}

const MAX_EXPIRY_DAYS = 28;
export const TITLE_MAX = 50;
export const BODY_MAX = 150;

const text = {
    name: z.string().trim().min(1, 'Name the campaign').max(80),
    title: z.string().trim().min(1, 'Write a title').max(TITLE_MAX, `Titles are at most ${TITLE_MAX} characters`),
    body: z.string().trim().min(1, 'Write the message').max(BODY_MAX, `Messages are at most ${BODY_MAX} characters`),
};
const date = z.coerce.date();

export const draftSchema = z.object({
    ...text,
    kind: z.enum(['PROMOTIONAL', 'SERVICE']),
    link: linkSchema,
    audience: audienceSchema,
    expiresAt: date,
}).strict();

/** Edits never fill in defaults the admin didn't send (Zod 4: .default() survives .partial()). */
export const draftEditSchema = z.object({
    ...text,
    kind: z.enum(['PROMOTIONAL', 'SERVICE']),
    link: linkSchema,
    audience: z.unknown(),
    expiresAt: date,
}).partial().strict();

export const scheduleSchema = z.object({
    scheduledFor: date.optional(),
    confirmCount: z.number().int().min(0),
}).strict();

type Db = PrismaClient;

export type AudienceCount = { matching: number; withApp: number; reachable: number };

export async function countAudience(kind: CampaignKind, rawAudience: unknown, now = new Date(), db: Db = prisma): Promise<AudienceCount> {
    const parsed = audienceSchema.safeParse(rawAudience);
    if (!parsed.success) throw new AudienceError(parsed.error.issues[0]?.message ?? 'Check the audience filters');
    const audience = validateAudience(kind, parsed.data);
    const settings = await campaignSettings(db);
    const [row] = await db.$queryRaw<AudienceCount[]>(countSql({ kind, audience, minAppCode: minAppCode(settings), now }));
    return row ?? { matching: 0, withApp: 0, reachable: 0 };
}

function checkExpiry(expiresAt: Date, now: Date, scheduledFor?: Date | null) {
    if (expiresAt.getTime() <= now.getTime() + 15 * 60_000) throw new CampaignError('The offer must stay open at least 15 minutes from now');
    if (expiresAt.getTime() > now.getTime() + MAX_EXPIRY_DAYS * 86_400_000) throw new CampaignError(`Expiry can be at most ${MAX_EXPIRY_DAYS} days ahead`);
    if (scheduledFor && expiresAt <= scheduledFor) throw new CampaignError('It would expire before it is sent');
}

async function load(id: string, db: Db) {
    const c = await db.pushCampaign.findUnique({ where: { id } });
    if (!c) throw new CampaignError('Not found', 404);
    return c;
}

export async function createDraft(input: z.infer<typeof draftSchema>, adminId: string, now = new Date(), db: Db = prisma) {
    validateAudience(input.kind, input.audience);
    checkExpiry(input.expiresAt, now);
    await checkLink(input.link, db);
    return db.pushCampaign.create({
        data: { name: input.name, kind: input.kind, title: input.title, body: input.body, link: input.link, audience: input.audience as Prisma.InputJsonValue, expiresAt: input.expiresAt, createdById: adminId },
    });
}

export async function updateDraft(id: string, input: z.infer<typeof draftEditSchema>, now = new Date(), db: Db = prisma) {
    const c = await load(id, db);
    if (c.status !== 'DRAFT') throw new CampaignError('A scheduled or sent campaign cannot be edited. Cancel it and make a copy.', 409);
    const kind = input.kind ?? c.kind;
    const audienceInput = input.audience ?? c.audience;
    const parsed = audienceSchema.safeParse(audienceInput);
    if (!parsed.success) throw new AudienceError(parsed.error.issues[0]?.message ?? 'Check the audience filters');
    validateAudience(kind, parsed.data);
    if (input.expiresAt) checkExpiry(input.expiresAt, now);
    if (input.link) await checkLink(input.link, db);
    const textChanged = (['title', 'body', 'link', 'kind'] as const).some((k) => input[k] !== undefined && input[k] !== c[k]);
    // Only while it is still the draft we checked: a schedule in between must not get untested text.
    const saved = await db.pushCampaign.updateMany({
        where: { id, status: 'DRAFT', textVersion: c.textVersion },
        data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.body !== undefined ? { body: input.body } : {}),
            ...(input.link !== undefined ? { link: input.link } : {}),
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
            audience: parsed.data as Prisma.InputJsonValue,
            // A changed text (or kind, which changes the channel) has to be tested on a phone again.
            ...(textChanged ? { textVersion: { increment: 1 } } : {}),
        },
    });
    if (!saved.count) throw new CampaignError('The campaign was scheduled or changed meanwhile. Reload it.', 409);
    return load(id, db);
}

export async function deleteDraft(id: string, db: Db = prisma) {
    const { count } = await db.pushCampaign.deleteMany({ where: { id, status: 'DRAFT' } });
    if (!count) throw new CampaignError('Only drafts can be deleted', 409);
}

/** Sends the current text to the admin's own phones (every registered one, any app version). */
export async function sendTest(id: string, adminId: string, now = new Date(), db: Db = prisma, send: ExpoSend = sendViaExpo) {
    const c = await load(id, db);
    if (c.status !== 'DRAFT') throw new CampaignError('Only drafts are tested', 409);
    const tokens = (await db.pushToken.findMany({ where: { userId: adminId }, select: { token: true } })).map((t) => t.token);
    if (!tokens.length) throw new CampaignError('Sign in to the DocNow app on your phone and allow notifications first', 409);
    try {
        await deliverPush(db, tokens, campaignMessage(c, now), send);
    } catch (e: unknown) {
        throw new CampaignError(`The test did not reach your phone: ${e instanceof Error ? e.message : String(e)}`, 502);
    }
    const tested = await db.pushCampaign.updateMany({ where: { id, status: 'DRAFT', textVersion: c.textVersion }, data: { testedVersion: c.textVersion } });
    if (!tested.count) throw new CampaignError('The text changed while the test was sending. Send the test again.', 409);
    return { phones: tokens.length };
}

/**
 * Schedules a tested draft (send now = schedule for now). `confirmCount` must equal the reachable
 * count right now; when people joined or left since the admin looked, the new count comes back (409).
 */
export async function scheduleCampaign(id: string, input: z.infer<typeof scheduleSchema>, adminId: string, now = new Date(), db: Db = prisma) {
    const c = await load(id, db);
    if (c.status !== 'DRAFT') throw new CampaignError('This campaign was already scheduled or sent', 409);
    if (c.testedVersion !== c.textVersion) throw new CampaignError('Send the test to your phone first (the text changed since the last test)', 409);
    const scheduledFor = input.scheduledFor && input.scheduledFor > now ? input.scheduledFor : now;
    checkExpiry(c.expiresAt, now, scheduledFor);
    await checkLink(c.link, db);
    const count = await countAudience(c.kind, c.audience, now, db);
    if (count.reachable === 0) throw new CampaignError('Nobody can receive this campaign', 409, { count });
    if (count.reachable !== input.confirmCount) {
        throw new CampaignError(`The audience changed: ${count.reachable.toLocaleString('en-IN')} people now. Check it and confirm again.`, 409, { count });
    }
    const moved = await db.pushCampaign.updateMany({
        where: { id, status: 'DRAFT', textVersion: c.textVersion },
        data: { status: 'SCHEDULED', scheduledFor, sentById: adminId },
    });
    if (!moved.count) throw new CampaignError('The campaign changed meanwhile. Reload it.', 409);
    const settings = await campaignSettings(db);
    // Offers wait for quiet hours to end; tell the admin when it will really go.
    const startsAt = c.kind === 'PROMOTIONAL' && inQuietHours(settings, scheduledFor) ? quietHoursEnd(settings, scheduledFor) : scheduledFor;
    return { campaign: await load(id, db), count, startsAt };
}

export async function cancelCampaign(id: string, adminId: string, now = new Date(), db: Db = prisma) {
    const c = await load(id, db);
    const moved = await db.pushCampaign.updateMany({
        where: { id, status: { in: ['SCHEDULED', 'SENDING'] } },
        data: { status: 'CANCELLED', cancelledAt: now, cancelledById: adminId, finishedAt: now },
    });
    if (!moved.count) throw new CampaignError(c.status === 'DRAFT' ? 'A draft is not scheduled: delete it instead' : 'This campaign already finished', 409);
    // Rows a sender run already claimed finish; everything else stops here.
    const { count } = await db.pushCampaignDelivery.updateMany({ where: { campaignId: id, status: 'QUEUED', claimedAt: null }, data: { status: 'SKIPPED', skipReason: 'CANCELLED' } });
    return { stopped: count, wasSending: c.status === 'SENDING' };
}

/** Edit after scheduling = cancel + copy: the copy is a new, untested draft. */
export async function copyCampaign(id: string, adminId: string, now = new Date(), db: Db = prisma) {
    const c = await load(id, db);
    const day = 86_400_000;
    const expiresAt = c.expiresAt.getTime() > now.getTime() + day ? c.expiresAt : new Date(now.getTime() + 2 * day);
    return db.pushCampaign.create({
        data: {
            name: `${c.name} (copy)`.slice(0, 80), kind: c.kind, title: c.title, body: c.body, link: c.link,
            audience: c.audience as Prisma.InputJsonValue, expiresAt, createdById: adminId, copiedFromId: c.id,
        },
    });
}

export type CampaignStats = {
    queued: number; sent: number; delivered: number; opened: number; failed: number; skipped: number;
    skipReasons: Record<string, number>;
};

export async function campaignStats(ids: string[], db: Db = prisma): Promise<Map<string, CampaignStats>> {
    const out = new Map<string, CampaignStats>();
    if (!ids.length) return out;
    const rows = await db.$queryRaw<{ campaignId: string; status: string; skipReason: string | null; n: number; delivered: number; opened: number }[]>`
        SELECT d."campaignId", d."status", d."skipReason", count(*)::int AS n,
               count(*) FILTER (WHERE d."receiptStatus" = 'ok')::int AS delivered,
               count(*) FILTER (WHERE d."openedAt" IS NOT NULL)::int AS opened
        FROM "PushCampaignDelivery" d WHERE d."campaignId" = ANY(${ids}::text[])
        GROUP BY d."campaignId", d."status", d."skipReason"`;
    for (const id of ids) out.set(id, { queued: 0, sent: 0, delivered: 0, opened: 0, failed: 0, skipped: 0, skipReasons: {} });
    for (const r of rows) {
        const s = out.get(r.campaignId)!;
        if (r.status === 'QUEUED') s.queued += r.n;
        if (r.status === 'SENT') { s.sent += r.n; s.delivered += r.delivered; s.opened += r.opened; }
        if (r.status === 'FAILED') { s.failed += r.n; s.skipReasons[r.skipReason ?? 'FAILED'] = (s.skipReasons[r.skipReason ?? 'FAILED'] ?? 0) + r.n; }
        if (r.status === 'SKIPPED') { s.skipped += r.n; s.skipReasons[r.skipReason ?? 'SKIPPED'] = (s.skipReasons[r.skipReason ?? 'SKIPPED'] ?? 0) + r.n; }
    }
    return out;
}

export async function listCampaigns(q: { status?: PushCampaign['status']; cursor?: string; take?: number }, db: Db = prisma) {
    const take = Math.min(q.take ?? 30, 100);
    const rows = await db.pushCampaign.findMany({
        where: q.status ? { status: q.status } : {},
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    const stats = await campaignStats(page.map((c) => c.id), db);
    return { campaigns: page.map((c) => ({ ...c, stats: stats.get(c.id)! })), nextCursor: rows.length > take ? page[page.length - 1].id : null };
}

export async function campaignDetail(id: string, db: Db = prisma) {
    const c = await load(id, db);
    const stats = (await campaignStats([id], db)).get(id)!;
    return { ...c, stats, tested: c.testedVersion === c.textVersion };
}

// ─── Saved audiences ───────────────────────────────────────────────────────────────────────────

export const savedAudienceSchema = z.object({ name: z.string().trim().min(1).max(60), filters: z.unknown() }).strict();

export async function saveAudience(input: z.infer<typeof savedAudienceSchema>, adminId: string, db: Db = prisma) {
    const parsed = audienceSchema.safeParse(input.filters);
    if (!parsed.success) throw new AudienceError(parsed.error.issues[0]?.message ?? 'Check the audience filters');
    try {
        return await db.savedAudience.create({ data: { name: input.name, filters: parsed.data as Prisma.InputJsonValue, createdById: adminId } });
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new CampaignError('An audience with that name already exists', 409);
        throw e;
    }
}

export const listSavedAudiences = (db: Db = prisma) => db.savedAudience.findMany({ orderBy: { name: 'asc' }, take: 200 });

export async function deleteSavedAudience(id: string, db: Db = prisma) {
    const { count } = await db.savedAudience.deleteMany({ where: { id } });
    if (!count) throw new CampaignError('Not found', 404);
}

export type { Audience };
