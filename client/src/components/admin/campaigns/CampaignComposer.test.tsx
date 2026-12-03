// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Campaign, CampaignOptions } from '@/lib/campaigns/types';

const m = vi.hoisted(() => ({
    count: vi.fn(), create: vi.fn(), update: vi.fn(), test: vi.fn(), schedule: vi.fn(), audiences: vi.fn(), searchCatalog: vi.fn(),
    onScheduled: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(),
}));
vi.mock('@/lib/campaigns/api', () => ({
    campaigns: { count: m.count, create: m.create, update: m.update, test: m.test, schedule: m.schedule, audiences: m.audiences, searchCatalog: m.searchCatalog },
    changedCount: (e: { response?: { data?: { count?: unknown } } }) => e?.response?.data?.count ?? null,
}));
vi.mock('@/lib/consult/api', () => ({ errorMessage: (e: { response?: { data?: { error?: string } }; message?: string }) => e?.response?.data?.error ?? e?.message ?? 'Something went wrong' }));
vi.mock('react-hot-toast', () => ({ default: { success: m.toastSuccess, error: m.toastError } }));

const { CampaignComposer } = await import('./CampaignComposer');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const OPTIONS: CampaignOptions = {
    links: { home: 'Home', tests: 'Lab tests', wallet: 'Wallet' },
    settings: { dailyCap: 1, weeklyCap: 3, quietStart: '21:00', quietEnd: '09:00', minAppVersion: '1.1.0' },
    cities: [{ city: 'Lucknow', people: 40 }],
    promos: [],
    camps: [],
};
const stats = { queued: 0, sent: 0, delivered: 0, opened: 0, failed: 0, skipped: 0, skipReasons: {} };
const saved = (over: Partial<Campaign> = {}): Campaign => ({
    id: 'c1', name: 'Diwali', kind: 'PROMOTIONAL', title: 'Full-body checkup at ₹999', body: 'Home collection included.', link: 'home',
    audience: { role: 'PATIENTS', excludeRecentPayers: true }, textVersion: 1, testedVersion: 0, scheduledFor: null,
    expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), status: 'DRAFT', createdById: 'a1', sentById: null, copiedFromId: null,
    recipientCount: null, startedAt: null, finishedAt: null, cancelledAt: null, failure: null, createdAt: '', updatedAt: '', stats, ...over,
});

const text = () => document.body.textContent ?? '';
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (label: string | RegExp) => Array.from(document.querySelectorAll('button')).find((b) => (typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent ?? ''))) as HTMLButtonElement;
const flush = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = (el: HTMLElement) => act(async () => { el.click(); });
async function fill(id: string, value: string) {
    const el = byId<HTMLInputElement>(id);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
    await act(async () => {
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
const tickChecklist = async () => {
    for (const box of Array.from(document.querySelectorAll<HTMLInputElement>('fieldset input[type=checkbox]')).slice(-3)) if (!box.checked) await click(box);
};

let root: ReturnType<typeof createRoot>;
async function render(initial?: Campaign) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<CampaignComposer initial={initial} options={OPTIONS} onScheduled={m.onScheduled} />));
    await flush(600); // the live count waits 500 ms
}

beforeEach(() => {
    vi.clearAllMocks();
    m.audiences.mockResolvedValue([]);
    m.count.mockResolvedValue({ matching: 12400, withApp: 7900, reachable: 3100 });
});
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

describe('CampaignComposer', () => {
    it('shows the live count with the opt-in note', async () => {
        await render();
        expect(byId('campaign-name')).toBeTruthy();
        expect(text()).toContain('12,400 match · 7,900 have the app · 3,100 accept offers');
        expect(m.count).toHaveBeenCalledWith('PROMOTIONAL', { role: 'PATIENTS', excludeRecentPayers: true });
    });

    it('says what is missing and saves nothing', async () => {
        await render();
        await click(button('Save draft'));
        expect(text()).toContain('Name the campaign');
        expect(text()).toContain('Write a title');
        expect(text()).toContain('Write the message');
        expect(m.create).not.toHaveBeenCalled();
    });

    it('counts characters and refuses a title over 50', async () => {
        await render();
        await fill('campaign-name', 'Long');
        await fill('campaign-title', 'x'.repeat(51));
        await fill('campaign-body', 'Body');
        expect(text()).toContain('51/50');
        await click(button('Save draft'));
        expect(text()).toContain('Titles are at most 50 characters');
        expect(m.create).not.toHaveBeenCalled();
    });

    it('warns when a service update reads like an offer', async () => {
        await render();
        await click(document.querySelector<HTMLInputElement>('input[value=SERVICE]')!);
        await fill('campaign-title', 'Flat 20% off this week');
        expect(text()).toContain('This reads like an offer');
    });

    it('will not send until the draft is saved, tested and the checklist ticked', async () => {
        m.create.mockResolvedValue(saved());
        m.test.mockResolvedValue({ phones: 1 });
        await render();
        expect(button('Send now…').disabled).toBe(true);
        await fill('campaign-name', 'Diwali');
        await fill('campaign-title', 'Full-body checkup at ₹999');
        await fill('campaign-body', 'Home collection included.');
        await click(button(/Send test to my phone/));
        await flush();
        expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Diwali', kind: 'PROMOTIONAL', link: 'home', audience: { role: 'PATIENTS', excludeRecentPayers: true } }));
        expect(m.test).toHaveBeenCalledWith('c1');
        expect(text()).toContain('Tested on your phone');
        expect(button('Send now…').disabled).toBe(true);
        expect(document.querySelector('[data-testid=blockers]')?.textContent).toContain('Tick the checklist');
        await tickChecklist();
        expect(button('Send now…').disabled).toBe(false);
    });

    it('needs a new test after the text changes', async () => {
        await render(saved({ testedVersion: 1 }));
        expect(text()).toContain('Tested on your phone');
        await fill('campaign-body', 'Changed text');
        expect(text()).toContain('Not tested yet');
    });

    it('confirms exactly the count it shows, typed above 1,000', async () => {
        m.count.mockResolvedValue({ matching: 2000, withApp: 1800, reachable: 1500 });
        m.schedule.mockResolvedValue({ campaign: saved({ status: 'SENDING' }), count: { matching: 2000, withApp: 1800, reachable: 1500 }, startsAt: new Date().toISOString() });
        await render(saved({ testedVersion: 1 }));
        await tickChecklist();
        await click(button('Send now…'));
        await flush();
        expect(document.querySelector('[data-testid=confirm-count]')?.textContent).toBe('1,500');
        const send = button('Send to 1,500');
        expect(send.disabled).toBe(true);
        await fill('confirm-typed', '1499');
        expect(button('Send to 1,500').disabled).toBe(true);
        await fill('confirm-typed', '1,500');
        await click(button('Send to 1,500'));
        await flush();
        expect(m.schedule).toHaveBeenCalledWith('c1', 1500, undefined);
        expect(m.onScheduled).toHaveBeenCalledWith(expect.objectContaining({ status: 'SENDING' }));
    });

    it('shows the new count when the audience moved, and confirms that one', async () => {
        m.count.mockResolvedValue({ matching: 10, withApp: 9, reachable: 8 });
        m.schedule
            .mockRejectedValueOnce({ response: { status: 409, data: { error: 'The audience changed: 7 people now. Check it and confirm again.', count: { matching: 9, withApp: 8, reachable: 7 } } } })
            .mockResolvedValueOnce({ campaign: saved({ status: 'SENDING' }), count: { matching: 9, withApp: 8, reachable: 7 }, startsAt: new Date().toISOString() });
        await render(saved({ testedVersion: 1 }));
        await tickChecklist();
        await click(button('Send now…'));
        await flush();
        await click(button('Send to 8'));
        await flush();
        expect(text()).toContain('The audience changed: 7 people now');
        expect(document.querySelector('[data-testid=confirm-count]')?.textContent).toBe('7');
        await click(button('Send to 7'));
        await flush();
        expect(m.schedule).toHaveBeenLastCalledWith('c1', 7, undefined);
    });

    it('schedules for an IST time', async () => {
        m.count.mockResolvedValue({ matching: 3, withApp: 3, reachable: 3 });
        m.schedule.mockResolvedValue({ campaign: saved({ status: 'SCHEDULED' }), count: { matching: 3, withApp: 3, reachable: 3 }, startsAt: '2030-01-01T04:30:00.000Z' });
        // Tomorrow at 10:00 IST, as typed into the field; expiry three days out.
        const day = new Date(Date.now() + 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
        const c = saved({ testedVersion: 1, expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });
        await render(c);
        await click(document.querySelectorAll<HTMLInputElement>('input[name=campaign-when]')[1]);
        await fill('campaign-scheduled', `${day}T10:00`);
        await tickChecklist();
        expect(document.querySelector('[data-testid=blockers]')).toBeNull();
        await click(button('Schedule…'));
        await flush();
        await click(button('Schedule for 3'));
        await flush();
        // 10:00 IST = 04:30 UTC, whatever zone the browser is in.
        expect(m.schedule).toHaveBeenCalledWith('c1', 3, `${day}T04:30:00.000Z`);
    });
});
