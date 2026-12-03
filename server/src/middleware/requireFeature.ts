/**
 * Hides a feature behind its flag. Runs before the router's own login check, so it reads the
 * session itself: a logged-out caller, a bad token and a non-tester all get the same 404 the app
 * gives for any unknown path, never a 401/403 that would show the route exists.
 */
import { NextFunction, Request, Response } from 'express';
import { accessTokenFrom, verifyAccessToken } from './auth';
import { FeatureKey, isFeatureOn, Viewer } from '../services/featureFlags';
import { logger } from '../utils/logger';

/** The logged-in caller, or null. Never rejects the request. */
export async function viewerFrom(req: Request): Promise<Viewer> {
    const token = accessTokenFrom(req);
    if (!token) return null;
    try {
        const check = await verifyAccessToken(token);
        return check.ok ? check.user : null;
    } catch {
        return null;
    }
}

export function notFound(res: Response) {
    res.status(404).json({ error: 'Not found' });
}

/** Lets the request through when any of `keys` is on for the caller. */
export function requireFeature(...keys: FeatureKey[]) {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            // On for everyone: no session lookup needed.
            for (const key of keys) {
                if (await isFeatureOn(key, null)) return next();
            }
            const viewer = await viewerFrom(req);
            for (const key of keys) {
                if (await isFeatureOn(key, viewer)) return next();
            }
            return notFound(res);
        } catch (error) {
            logger.error({ error, keys }, 'require_feature_failed');
            return notFound(res);
        }
    };
}
