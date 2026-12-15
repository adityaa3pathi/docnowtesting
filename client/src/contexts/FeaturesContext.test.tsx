// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ get: vi.fn(), auth: { user: null as null | { id: string }, isInitialized: true } }));
vi.mock('@/lib/api', () => ({ default: { get: m.get } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => m.auth }));
const { FeaturesProvider, FeatureGate, useFeature } = await import('./FeaturesContext');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });

function Probe() {
    return <span data-testid="consult">{String(useFeature('consult'))}</span>;
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const shown = () => document.querySelector('[data-testid="consult"]')?.textContent;

let root: ReturnType<typeof createRoot>;
async function render(initial?: { consult: boolean; push_campaigns: boolean; medicines?: boolean }) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const tree = () => (
        <FeaturesProvider initial={initial && { medicines: false, ...initial }}>
            <Probe />
            <FeatureGate feature="consult" fallback={<i>lab only</i>}><b>consult section</b></FeatureGate>
        </FeaturesProvider>
    );
    await act(async () => root.render(tree()));
    return { rerender: () => act(async () => root.render(tree())) };
}

beforeEach(() => {
    m.get.mockReset();
    m.auth = { user: null, isInitialized: true };
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('FeaturesProvider', () => {
    it('starts from the server\'s public answer, then shows what /api/features says for this visitor', async () => {
        m.get.mockResolvedValue({ data: { features: { consult: true, push_campaigns: false } } });
        await render({ consult: false, push_campaigns: false });
        expect(m.get).toHaveBeenCalledWith('/features');
        await flush();
        expect(shown()).toBe('true');
        expect(document.body.textContent).toContain('consult section');
    });

    it('asks again when someone signs in (a tester sees consult without a reload)', async () => {
        m.get.mockResolvedValueOnce({ data: { features: { consult: false, push_campaigns: false } } });
        const view = await render();
        await flush();
        expect(shown()).toBe('false');
        expect(document.body.textContent).toContain('lab only');

        m.auth = { user: { id: 'tester' }, isInitialized: true };
        m.get.mockResolvedValueOnce({ data: { features: { consult: true, push_campaigns: false } } });
        await view.rerender();
        await flush();
        expect(m.get).toHaveBeenCalledTimes(2);
        expect(shown()).toBe('true');
    });

    it('a slow answer for the previous account never overwrites the newer one', async () => {
        let releaseOld!: (v: unknown) => void;
        m.get.mockReturnValueOnce(new Promise((r) => { releaseOld = r; }));
        m.auth = { user: { id: 'tester' }, isInitialized: true };
        const view = await render();
        m.auth = { user: null, isInitialized: true };
        m.get.mockResolvedValueOnce({ data: { features: { consult: false, push_campaigns: false } } });
        await view.rerender();
        await flush();
        await act(async () => { releaseOld({ data: { features: { consult: true, push_campaigns: false } } }); });
        await flush();
        expect(shown()).toBe('false');
    });

    it('waits for the session check before asking', async () => {
        m.auth = { user: null, isInitialized: false };
        await render();
        expect(m.get).not.toHaveBeenCalled();
    });

    it('keeps the server\'s answer when the request fails, and ignores unknown or non-true values', async () => {
        m.get.mockRejectedValueOnce(new Error('offline'));
        await render({ consult: true, push_campaigns: false });
        await flush();
        expect(shown()).toBe('true');

        act(() => root.unmount());
        m.get.mockResolvedValueOnce({ data: { features: { consult: 'yes', other: true } } });
        await render({ consult: false, push_campaigns: false });
        await flush();
        expect(shown()).toBe('false');
    });

    it('without a provider every flag is off', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root.render(<Probe />));
        expect(shown()).toBe('false');
    });
});
