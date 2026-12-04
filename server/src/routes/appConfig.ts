/**
 * GET /api/app-config: what the mobile app checks at launch and on each return to the foreground.
 *
 * - minSupportedVersion: a build older than this (per platform) shows a full-screen "Please update"
 *   screen. null means every version is allowed, which is the default until the env var is set.
 * - storeUrl: where that screen's button goes. Android defaults to the Play listing; iOS has no
 *   default until the App Store listing exists.
 *
 * Read from the environment on each request, so a change applies on the next restart:
 *   MOBILE_MIN_VERSION_ANDROID, MOBILE_MIN_VERSION_IOS  (x.y.z, e.g. 1.3.0)
 *   MOBILE_STORE_URL_ANDROID,   MOBILE_STORE_URL_IOS    (https://…)
 * A malformed value is ignored (logged once) rather than locking every user out.
 *
 * Public and identical for everyone, so it needs no auth and no rate limit beyond the proxy's.
 */
import { Request, Response, Router } from 'express';
import { logger } from '../utils/logger';

export type MobilePlatform = 'ios' | 'android';
export type AppConfig = {
    minSupportedVersion: Record<MobilePlatform, string | null>;
    storeUrl: Record<MobilePlatform, string | null>;
};

export const DEFAULT_STORE_URL: Record<MobilePlatform, string | null> = {
    android: 'https://play.google.com/store/apps/details?id=in.docnow.app',
    ios: null,
};

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

const warned = new Set<string>();
function warnOnce(name: string, value: string) {
    if (warned.has(name)) return;
    warned.add(name);
    logger.warn({ name, value }, 'app_config_env_ignored');
}

function readVersion(name: string): string | null {
    const raw = process.env[name]?.trim();
    if (!raw) return null;
    if (VERSION.test(raw)) return raw;
    warnOnce(name, raw);
    return null;
}

function readUrl(name: string, fallback: string | null): string | null {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    try {
        if (new URL(raw).protocol === 'https:') return raw;
    } catch {
        // falls through to the warning
    }
    warnOnce(name, raw);
    return fallback;
}

export function readAppConfig(): AppConfig {
    return {
        minSupportedVersion: {
            ios: readVersion('MOBILE_MIN_VERSION_IOS'),
            android: readVersion('MOBILE_MIN_VERSION_ANDROID'),
        },
        storeUrl: {
            ios: readUrl('MOBILE_STORE_URL_IOS', DEFAULT_STORE_URL.ios),
            android: readUrl('MOBILE_STORE_URL_ANDROID', DEFAULT_STORE_URL.android),
        },
    };
}

const router = Router();

router.get('/', (_req: Request, res: Response) => {
    // Short shared cache: a raised minimum reaches everyone within a minute.
    res.set('Cache-Control', 'public, max-age=60');
    res.json(readAppConfig());
});

export default router;
