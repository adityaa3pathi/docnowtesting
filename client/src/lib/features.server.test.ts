import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (k: string) => (m.cookies.has(k) ? { name: k, value: m.cookies.get(k)! } : undefined) }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
const server = await import('./features.server');

const fetchMock = vi.fn();
beforeEach(() => {
    m.cookies.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.API_URL = 'http://api.internal:5000/api';
});
afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.API_URL;
});

const answer = (features: object) => ({ ok: true, json: async () => ({ features }) });

describe('server-side feature checks', () => {
    it('forwards only the access cookie, never cached', async () => {
        m.cookies.set('docnow_access', 'tok');
        m.cookies.set('docnow_refresh', 'secret');
        fetchMock.mockResolvedValue(answer({ consult: true, push_campaigns: false }));
        expect(await server.requestFeatures()).toEqual({ consult: true, push_campaigns: false, medicines: false });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('http://api.internal:5000/api/features');
        expect(init).toMatchObject({ cache: 'no-store', headers: { cookie: 'docnow_access=tok' } });
    });

    it('the public answer sends no cookie and is cached 30 s', async () => {
        m.cookies.set('docnow_access', 'tok');
        fetchMock.mockResolvedValue(answer({ consult: false, push_campaigns: false }));
        await server.publicFeatures();
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ next: { revalidate: 30 } });
        expect(fetchMock.mock.calls[0][1].headers).toBeUndefined();
    });

    it('anything but a good answer is all off (API down, an older API without /features)', async () => {
        fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
        expect(await server.publicFeatures()).toEqual({ consult: false, push_campaigns: false, medicines: false });
        fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
        expect(await server.requestFeatures()).toEqual({ consult: false, push_campaigns: false, medicines: false });
    });

    it('uses an absolute API address only (a relative /api cannot be fetched from the server)', () => {
        delete process.env.API_URL;
        process.env.NEXT_PUBLIC_API_URL = '/api';
        expect(server.serverApiBase()).toBe('http://localhost:5000/api');
        process.env.NEXT_PUBLIC_API_URL = 'https://api.docnow.in/api/';
        expect(server.serverApiBase()).toBe('https://api.docnow.in/api');
        delete process.env.NEXT_PUBLIC_API_URL;
    });

    it('page gate: on for everyone is read from the cached public answer, no per-visitor call', async () => {
        m.cookies.set('docnow_access', 'tok');
        fetchMock.mockResolvedValue(answer({ consult: true }));
        expect(await server.serverFeatureAccess('consult')).toBe('on');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ next: { revalidate: 30 } });
    });

    it('page gate: on → render; off → 404; lapsed access cookie with a session → refresh first', async () => {
        fetchMock.mockResolvedValue(answer({ consult: true }));
        expect(await server.serverFeatureAccess('consult')).toBe('on');

        fetchMock.mockResolvedValue(answer({ consult: false }));
        expect(await server.serverFeatureAccess('consult')).toBe('off');
        await expect(server.requireServerFeature('consult')).rejects.toThrow('NEXT_NOT_FOUND');

        m.cookies.set('docnow_csrf', 'c');
        expect(await server.serverFeatureAccess('consult')).toBe('refresh');
        // A live access cookie means the server's "off" is final.
        m.cookies.set('docnow_access', 'tok');
        expect(await server.serverFeatureAccess('consult')).toBe('off');
        // ...unless the API refused it (session rotated or revoked): renew first.
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ features: { consult: false }, sessionRejected: true }) });
        expect(await server.serverFeatureAccess('consult')).toBe('refresh');
        m.cookies.delete('docnow_csrf');
        expect(await server.serverFeatureAccess('consult')).toBe('off');
    });
});
