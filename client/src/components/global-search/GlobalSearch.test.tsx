// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ consult: false }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/useGlobalSearch', () => ({ useGlobalSearch: () => ({ results: [], isLoading: false, isError: false }) }));
vi.mock('@/contexts/FeaturesContext', () => ({ useFeature: (k: string) => (k === 'consult' ? m.consult : false) }));
const { GlobalSearch } = await import('./GlobalSearch');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });

let root: ReturnType<typeof createRoot>;
async function render() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<GlobalSearch />));
    return document.body.querySelector('input')!;
}
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('search box wording follows the consult flag', () => {
    it('off: no doctor consultation wording', async () => {
        m.consult = false;
        const input = await render();
        expect(input.placeholder).toBe('Search for tests, packages and more');
        expect(input.getAttribute('aria-label')).toBe('Search for tests, packages and more');
    });

    it('on: mentions doctor consultation', async () => {
        m.consult = true;
        const input = await render();
        expect(input.placeholder).toContain('doctor consultation');
    });
});
