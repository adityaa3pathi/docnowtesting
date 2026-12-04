/** GET /api/app-config: the mobile app's minimum versions and store links, read from the environment. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '../modules/consultations/test/http';
import appConfigRoutes, { DEFAULT_STORE_URL, readAppConfig } from './appConfig';

const VARS = ['MOBILE_MIN_VERSION_IOS', 'MOBILE_MIN_VERSION_ANDROID', 'MOBILE_STORE_URL_IOS', 'MOBILE_STORE_URL_ANDROID'] as const;
const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));

afterEach(() => {
    for (const k of VARS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

describe('readAppConfig', () => {
    it('allows every version and uses the default store links when nothing is set', () => {
        for (const k of VARS) delete process.env[k];
        expect(readAppConfig()).toEqual({
            minSupportedVersion: { ios: null, android: null },
            storeUrl: DEFAULT_STORE_URL,
        });
    });

    it('reads a minimum and a store link per platform', () => {
        process.env.MOBILE_MIN_VERSION_IOS = '1.3.0';
        process.env.MOBILE_MIN_VERSION_ANDROID = ' 1.2.1 ';
        process.env.MOBILE_STORE_URL_IOS = 'https://apps.apple.com/in/app/docnow/id123';
        process.env.MOBILE_STORE_URL_ANDROID = 'https://play.google.com/store/apps/details?id=in.docnow.app&hl=en';
        expect(readAppConfig()).toEqual({
            minSupportedVersion: { ios: '1.3.0', android: '1.2.1' },
            storeUrl: {
                ios: 'https://apps.apple.com/in/app/docnow/id123',
                android: 'https://play.google.com/store/apps/details?id=in.docnow.app&hl=en',
            },
        });
    });

    it('ignores a malformed minimum instead of locking everyone out', () => {
        process.env.MOBILE_MIN_VERSION_ANDROID = '1.3';
        process.env.MOBILE_MIN_VERSION_IOS = 'latest';
        expect(readAppConfig().minSupportedVersion).toEqual({ ios: null, android: null });
    });

    it('ignores a store link that is not https', () => {
        process.env.MOBILE_STORE_URL_ANDROID = 'http://example.com/app';
        process.env.MOBILE_STORE_URL_IOS = 'not a url';
        expect(readAppConfig().storeUrl).toEqual(DEFAULT_STORE_URL);
    });
});

describe('GET /api/app-config', () => {
    let app: Awaited<ReturnType<typeof serve>>;
    beforeAll(async () => {
        app = await serve('/api/app-config', appConfigRoutes);
    });
    afterAll(() => app.close());

    it('answers without a session, with a short shared cache', async () => {
        process.env.MOBILE_MIN_VERSION_ANDROID = '1.2.0';
        delete process.env.MOBILE_MIN_VERSION_IOS;
        const res = await fetch(`${app.url}/api/app-config`);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('public, max-age=60');
        const body = await res.json();
        expect(body.minSupportedVersion).toEqual({ ios: null, android: '1.2.0' });
        expect(body.storeUrl.android).toBe(DEFAULT_STORE_URL.android);
    });
});
