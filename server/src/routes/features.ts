/**
 * Feature flags over HTTP.
 * - GET /api/features: the flags resolved for the caller. Logged out (or a bad token) works too:
 *   then a flag is on only when it is on for everyone. Never cached by browsers or proxies.
 * - /api/admin/features: SUPER_ADMIN only. Switch a flag, add/remove testers by phone, history.
 */
import { Response, Router } from 'express';
import { z } from 'zod';
import { accessTokenFrom, authMiddleware, AuthRequest } from '../middleware/auth';
import { requireSuperAdmin } from '../middleware/adminAuth';
import { rateLimiter } from '../middleware/rateLimiter';
import { viewerFrom } from '../middleware/requireFeature';
import {
    addTester, FeatureFlagError, isFeatureKey, listAudit, listFlags, removeTester, resolveFeatures, setFlagEnabled,
} from '../services/featureFlags';

export const featureRoutes = Router();
export const featureAdminRoutes = Router();

// No rate limit: the web server asks on behalf of every visitor from one address (server-side page
// checks), so a per-IP limit would be shared by everyone. It costs a cached read plus, with a
// token, the same user lookup every signed-in request makes.
featureRoutes.get('/', async (req, res: Response) => {
    try {
        const viewer = await viewerFrom(req);
        const features = await resolveFeatures(viewer);
        // Per person: a shared cache must never hand a tester's answer to someone else.
        res.set('Cache-Control', 'private, no-store');
        res.set('Vary', 'Cookie, Authorization');
        // A token came but was refused (expired, rotated, revoked): the answer is the logged-out one,
        // and the web page gate knows to renew the session and ask again instead of showing a 404.
        res.json({ features, ...(accessTokenFrom(req) && !viewer ? { sessionRejected: true } : {}) });
    } catch (e) {
        console.error('[Features] resolve failed:', e);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

const admin = [authMiddleware, requireSuperAdmin, rateLimiter(60, 60, 'feature_flags_admin')] as const;

function fail(res: Response, e: unknown) {
    if (e instanceof FeatureFlagError) return res.status(e.status).json({ error: e.message });
    if (e instanceof z.ZodError) return res.status(400).json({ error: e.issues[0]?.message ?? 'Invalid input' });
    console.error('[Features] admin request failed:', e);
    return res.status(500).json({ error: 'Internal Server Error' });
}

function flagKey(req: AuthRequest, res: Response) {
    const key = String(req.params.key);
    if (!isFeatureKey(key)) { res.status(404).json({ error: 'Unknown feature' }); return null; }
    return key;
}

featureAdminRoutes.get('/', ...admin, async (_req: AuthRequest, res: Response) => {
    try {
        const [flags, audit] = await Promise.all([listFlags(), listAudit(100)]);
        res.json({ flags, audit });
    } catch (e) { fail(res, e); }
});

const switchSchema = z.object({ enabled: z.boolean() }).strict();

featureAdminRoutes.put('/:key', ...admin, async (req: AuthRequest, res: Response) => {
    try {
        const key = flagKey(req, res);
        if (!key) return;
        const { enabled } = switchSchema.parse(req.body ?? {});
        const changed = await setFlagEnabled(key, enabled, req.adminId!);
        res.json({ changed, flags: await listFlags() });
    } catch (e) { fail(res, e); }
});

const testerSchema = z.object({ mobile: z.string().trim().min(10, 'Enter a 10-digit mobile number').max(16) }).strict();

featureAdminRoutes.post('/:key/testers', ...admin, async (req: AuthRequest, res: Response) => {
    try {
        const key = flagKey(req, res);
        if (!key) return;
        const { mobile } = testerSchema.parse(req.body ?? {});
        const tester = await addTester(key, mobile, req.adminId!);
        res.status(201).json({ tester, flags: await listFlags() });
    } catch (e) { fail(res, e); }
});

featureAdminRoutes.delete('/:key/testers/:userId', ...admin, async (req: AuthRequest, res: Response) => {
    try {
        const key = flagKey(req, res);
        if (!key) return;
        await removeTester(key, String(req.params.userId), req.adminId!);
        res.json({ flags: await listFlags() });
    } catch (e) { fail(res, e); }
});
