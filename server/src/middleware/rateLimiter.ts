import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import type { Request, Response, NextFunction } from 'express';

// Fallback in-memory store if Redis is unconfigured
const fallbackStore = new Map<string, { count: number; resetAt: number }>();

// Cleanup expired entries every 5 minutes (for fallback)
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of fallbackStore) {
        if (entry.resetAt <= now) {
            fallbackStore.delete(key);
        }
    }
}, 5 * 60 * 1000);

let ratelimitCache: Record<string, Ratelimit> = {};
let redisClient: Redis | null = null;
let redisDisabledUntil = 0;
let consecutiveRedisErrors = 0;

function isRedisHealthy(): boolean {
    if (!redisClient) return false;
    if (Date.now() < redisDisabledUntil) return false;
    return true;
}

function handleRedisError(err: any) {
    consecutiveRedisErrors++;
    if (consecutiveRedisErrors >= 2) {
        // Circuit breaker: back off Redis for 5 minutes
        redisDisabledUntil = Date.now() + 5 * 60 * 1000;
        console.warn(`⚠️ Redis rate limiter failing (${err?.message || err}). Disabling Redis for 5 minutes; using in-memory fallback.`);
    } else {
        console.error("Redis Rate Limiter Error (falling back to in-memory):", err?.message || err);
    }
}

function handleRedisSuccess() {
    consecutiveRedisErrors = 0;
}

if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    redisClient = new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
} else {
    console.warn("⚠️ UPSTASH_REDIS_REST_URL missing. Using local memory for rate limiting (NOT production safe for multi-instance!).");
}

export interface RateLimiterOptions {
    /**
     * What to count requests against, instead of the caller (user id, else IP); e.g. the mobile number
     * a sign-in is for, so the limit holds across IPs. Returning undefined skips this limiter: the
     * route then rejects the request itself (e.g. a missing number).
     */
    key?: (req: Request) => string | undefined;
}

/**
 * Creates a rate limiter middleware backed by Redis distributed sliding window.
 * @param points  Max requests allowed in the window
 * @param durationSec  Window duration in seconds
 * @param keyPrefix  Prefix for rate limit keys
 */
export function rateLimiter(points: number, durationSec: number, keyPrefix: string = 'rl', options: RateLimiterOptions = {}) {
    // If Redis is configured, prepare Upstash limiter
    let upstashLimiter: Ratelimit | null = null;
    if (redisClient) {
        const cacheKey = `${points}:${durationSec}:${keyPrefix}`;
        if (!ratelimitCache[cacheKey]) {
            ratelimitCache[cacheKey] = new Ratelimit({
                redis: redisClient,
                limiter: Ratelimit.slidingWindow(points, `${durationSec} s`),
                prefix: `ratelimit:${keyPrefix}`,
            });
        }
        upstashLimiter = ratelimitCache[cacheKey];
    }

    return async (req: Request, res: Response, next: NextFunction) => {
        // We identify user by ID if authenticated, else IPv4 address, else anonymous
        // req.ip honours "trust proxy"; reading X-Forwarded-For directly would let callers pick their key.
        const ip = req.ip || req.socket?.remoteAddress;
        
        const custom = options.key ? options.key(req) : undefined;
        if (options.key && custom === undefined) return next();
        const identifier = custom ?? ((req as any).userId || ip || 'anonymous');
        const key = `${keyPrefix}:${identifier}`;

        if (upstashLimiter && isRedisHealthy()) {
            try {
                // Strict 500ms timeout on Redis calls so broken DNS or slow networks never stall user requests
                const limitPromise = upstashLimiter.limit(identifier as string);
                let timerId: NodeJS.Timeout;
                const timeoutPromise = new Promise<never>((_, reject) => {
                    timerId = setTimeout(() => reject(new Error('Redis rate limit timeout (500ms)')), 500);
                });
                const result = await Promise.race([limitPromise, timeoutPromise]);
                clearTimeout(timerId!);

                handleRedisSuccess();
                const { success, limit, remaining, reset } = result;
                res.setHeader('X-RateLimit-Limit', limit);
                res.setHeader('X-RateLimit-Remaining', remaining);
                res.setHeader('X-RateLimit-Reset', reset);

                if (!success) {
                    const retryAfter = Math.ceil((reset - Date.now()) / 1000);
                    res.set('Retry-After', String(retryAfter));
                    return res.status(429).json({
                        error: 'Too many requests. Please wait before trying again.',
                        retryAfter
                    });
                }
                return next();
            } catch (err) {
                handleRedisError(err);
                // Fall through to in-memory fallbackStore below
            }
        }

        // Fallback logic (in-memory)
        const now = Date.now();
        const entry = fallbackStore.get(key);

        if (entry && entry.resetAt > now) {
            if (entry.count >= points) {
                const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
                res.set('Retry-After', String(retryAfter));
                return res.status(429).json({
                    error: 'Too many requests. Please wait before trying again.',
                    retryAfter
                });
            }
            entry.count++;
        } else {
            fallbackStore.set(key, {
                count: 1,
                resetAt: now + durationSec * 1000
            });
        }
        return next();
    };
}
