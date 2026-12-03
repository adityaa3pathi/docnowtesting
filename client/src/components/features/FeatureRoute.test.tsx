// @vitest-environment jsdom
import { act, isValidElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ access: vi.fn(), get: vi.fn(), refresh: vi.fn() }));
vi.mock('@/lib/features.server', () => ({ serverFeatureAccess: m.access }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); }, useRouter: () => ({ refresh: m.refresh }) }));
vi.mock('@/lib/api', () => ({ default: { get: m.get } }));
const { FeatureRoute } = await import('./FeatureRoute');
const { SessionRetry } = await import('./SessionRetry');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => { m.access.mockReset(); m.get.mockReset(); m.refresh.mockReset(); });

describe('FeatureRoute (server layout gate)', () => {
    it('on: renders the section', async () => {
        m.access.mockResolvedValue('on');
        const out = await FeatureRoute({ feature: 'consult', children: <p>consult page</p> });
        expect(isValidElement(out)).toBe(true);
        expect(m.access).toHaveBeenCalledWith('consult');
    });

    it('off: Next\'s 404, before anything renders', async () => {
        m.access.mockResolvedValue('off');
        await expect(FeatureRoute({ feature: 'consult', children: <p>consult page</p> })).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it('lapsed access cookie: renders the session retry instead of the page', async () => {
        m.access.mockResolvedValue('refresh');
        const out = await FeatureRoute({ feature: 'consult', children: <p>consult page</p> });
        expect(isValidElement(out) && out.type).toBe(SessionRetry);
    });
});

describe('SessionRetry', () => {
    let root: ReturnType<typeof createRoot>;
    afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });
    async function render() {
        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root.render(<SessionRetry />));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    }

    it('renews the session once and asks the server again', async () => {
        m.get.mockResolvedValue({ data: { user: { id: 'u1' } } });
        await render();
        expect(m.get).toHaveBeenCalledWith('/auth/me', { skipLoginRedirect: true });
        expect(m.refresh).toHaveBeenCalledTimes(1);
        expect(document.body.textContent).not.toContain('could not be found');
    });

    it('no session: the same not-found a visitor without access gets', async () => {
        m.get.mockRejectedValue(new Error('401'));
        await render();
        expect(m.refresh).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('This page could not be found.');
    });
});
