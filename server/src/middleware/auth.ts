import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../db';
import { logger } from '../utils/logger';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
    throw new Error('JWT_SECRET is not defined in environment variables');
}

export interface AuthRequest extends Request {
    userId?: string;
    adminId?: string;
    adminName?: string;
}

/**
 * Logout and stolen-token detection revoke a session; without this its access token kept working
 * for up to 15 minutes. A session revoked by normal rotation has a successor and stays usable
 * until its short-lived token expires, so refreshing never logs anyone out.
 */
export function isSessionUsable(session: { revokedAt: Date | null; replacedById: string | null } | null | undefined): boolean {
    if (session === undefined) return true; // token issued before sessions were embedded
    if (session === null) return false;
    return !session.revokedAt || !!session.replacedById;
}

/** The access token from the web cookie, or the Authorization header (mobile/fallback). */
export function accessTokenFrom(req: Request): string | undefined {
    const cookie = req.cookies?.docnow_access;
    if (cookie) return cookie;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) return authHeader.split(' ')[1];
    return undefined;
}

export type AccessCheck =
    | { ok: true; user: { id: string; role: string } }
    | { ok: false; error: string };

/** Every check authMiddleware makes on a token: signature, account, block, token version, session. */
export async function verifyAccessToken(token: string): Promise<AccessCheck> {
    let decoded: { userId: string; tokenVersion: number; sessionId?: string };
    try {
        decoded = jwt.verify(token, JWT_SECRET!) as typeof decoded;
    } catch (error) {
        logger.warn({ error }, 'access_token_verification_failed');
        return { ok: false, error: 'Invalid or expired token' };
    }

    const [user, session] = await Promise.all([
        prisma.user.findUnique({
            where: { id: decoded.userId },
            select: { id: true, status: true, tokenVersion: true, role: true }
        }),
        decoded.sessionId
            ? prisma.session.findUnique({ where: { id: decoded.sessionId }, select: { revokedAt: true, replacedById: true } })
            : Promise.resolve(undefined),
    ]);

    if (!user) return { ok: false, error: 'User not found' };
    if (user.status === 'BLOCKED') return { ok: false, error: 'Account is blocked' };
    if (user.tokenVersion !== decoded.tokenVersion) return { ok: false, error: 'Session expired. Please log in again.' };
    if (!isSessionUsable(session)) return { ok: false, error: 'Session expired. Please log in again.' };
    return { ok: true, user: { id: user.id, role: user.role } };
}

export const authMiddleware = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const token = accessTokenFrom(req);
    if (!token) {
        res.status(401).json({ error: 'Authorization token missing' });
        return;
    }

    try {
        const check = await verifyAccessToken(token);
        if (!check.ok) {
            res.status(401).json({ error: check.error });
            return;
        }
        req.userId = check.user.id;
        next();
    } catch (error) {
        logger.warn({ error }, 'access_token_verification_failed');
        res.status(401).json({ error: 'Invalid or expired token' });
    }
};
