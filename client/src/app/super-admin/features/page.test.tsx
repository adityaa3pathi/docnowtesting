// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminFlag, FlagAuditRow } from '@/lib/featureAdmin';

const m = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), del: vi.fn() }));
vi.mock('@/lib/api', () => ({ default: { get: m.get, put: m.put, post: m.post, delete: m.del } }));
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
const { default: Page } = await import('./page');

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });

const flag = (over: Partial<AdminFlag> = {}): AdminFlag => ({
    key: 'consult', enabled: false, description: null, updatedAt: '2026-12-03T05:00:00.000Z', updatedBy: { id: 'a1', name: 'Asha Admin' }, testers: [], ...over,
});
const flags = (consult: Partial<AdminFlag> = {}) => [flag(consult), flag({ key: 'push_campaigns', updatedAt: null, updatedBy: null })];
const audit: FlagAuditRow[] = [
    { id: 'h1', flagKey: 'consult', action: 'TESTER_ADDED', createdAt: '2026-12-03T05:00:00.000Z', actor: { id: 'a1', name: 'Asha Admin' }, target: { id: 'u9', name: 'Ravi', mobile: '9000000009' } },
];

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const text = () => document.body.textContent ?? '';
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const button = (label: string, within: ParentNode = document.body) =>
    Array.from(within.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
const setInput = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};

let root: ReturnType<typeof createRoot>;
async function open() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<Page />));
    await flush();
}

beforeEach(() => {
    for (const f of Object.values(m)) f.mockReset();
    m.get.mockResolvedValue({ data: { flags: flags(), audit } });
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('super admin › feature flags', () => {
    it('lists each flag with its state, testers and the history', async () => {
        m.get.mockResolvedValue({ data: { flags: flags({ testers: [{ userId: 'u9', name: 'Ravi', mobile: '9000000009', role: 'USER', addedAt: '2026-12-03T05:00:00.000Z' }] }), audit } });
        await open();
        expect(m.get).toHaveBeenCalledWith('/admin/features');
        const consult = byTestId('flag-consult');
        expect(consult.textContent).toContain('Doctor consultations');
        expect(consult.textContent).toContain('OFF · testers only');
        expect(consult.textContent).toContain('Ravi · 9000000009');
        expect(consult.textContent).toContain('by Asha Admin');
        expect(byTestId('flag-push_campaigns').textContent).toContain('Push campaigns');
        expect(byTestId('flag-audit').textContent).toContain('Added tester Ravi');
    });

    it('asks before switching; Cancel changes nothing', async () => {
        await open();
        await act(async () => byTestId('flag-switch-consult').click());
        expect(text()).toContain('Switch ON for everyone? Doctor consultations');
        expect(text()).toContain('Every visitor and app user will see this feature');
        await act(async () => button('Cancel').click());
        expect(m.put).not.toHaveBeenCalled();
    });

    it('switches after the confirm, and shows the new state', async () => {
        await open();
        m.put.mockResolvedValue({ data: { changed: true, flags: flags({ enabled: true }) } });
        await act(async () => byTestId('flag-switch-consult').click());
        await act(async () => byTestId('flag-confirm').click());
        await flush();
        expect(m.put).toHaveBeenCalledWith('/admin/features/consult', { enabled: true });
        expect(byTestId('flag-consult').textContent).toContain('ON · everyone');
        expect(byTestId('flag-switch-consult').textContent).toBe('Switch OFF');
        // The history is read again so the switch shows up there.
        expect(m.get).toHaveBeenCalledTimes(2);
    });

    it('keeps the dialog open with the reason when the switch fails', async () => {
        await open();
        m.put.mockRejectedValue({ response: { data: { error: 'Forbidden: Super Admin access required' } } });
        await act(async () => byTestId('flag-switch-consult').click());
        await act(async () => byTestId('flag-confirm').click());
        await flush();
        expect(text()).toContain('Forbidden: Super Admin access required');
        expect(byTestId('flag-confirm')).toBeTruthy();
    });

    it('adds a tester by phone, and shows why a number was refused', async () => {
        await open();
        const card = byTestId('flag-consult');
        const input = card.querySelector('input') as HTMLInputElement;
        m.post.mockRejectedValueOnce({ response: { data: { error: 'No DocNow account uses this number' } } });
        await setInput(input, '6000000000');
        await act(async () => button('Add', card).click());
        await flush();
        expect(m.post).toHaveBeenCalledWith('/admin/features/consult/testers', { mobile: '6000000000' });
        expect(card.querySelector('[role="alert"]')?.textContent).toBe('No DocNow account uses this number');

        m.post.mockResolvedValueOnce({ data: { flags: flags({ testers: [{ userId: 'u2', name: 'Neha', mobile: '9000000002', role: 'DOCTOR', addedAt: '2026-12-03T06:00:00.000Z' }] }) } });
        await setInput(input, '+91 90000 00002');
        await act(async () => button('Add', card).click());
        await flush();
        expect(byTestId('flag-consult').textContent).toContain('Neha · 9000000002');
        expect(byTestId('flag-consult').textContent).toContain('DOCTOR');
        expect((byTestId('flag-consult').querySelector('input') as HTMLInputElement).value).toBe('');
    });

    it('removes a tester', async () => {
        m.get.mockResolvedValue({ data: { flags: flags({ testers: [{ userId: 'u9', name: 'Ravi', mobile: '9000000009', role: 'USER', addedAt: '2026-12-03T05:00:00.000Z' }] }), audit } });
        await open();
        m.del.mockResolvedValue({ data: { flags: flags() } });
        await act(async () => (document.querySelector('[aria-label="Remove Ravi"]') as HTMLButtonElement).click());
        await flush();
        expect(m.del).toHaveBeenCalledWith('/admin/features/consult/testers/u9');
        expect(byTestId('flag-consult').textContent).toContain('Testers (0)');
    });

    it('shows an error with Retry when the flags cannot be read', async () => {
        m.get.mockRejectedValueOnce({ response: { data: { error: 'Forbidden' } } });
        await open();
        expect(text()).toContain('Forbidden');
    });
});
