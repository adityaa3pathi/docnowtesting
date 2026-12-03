// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Campaign, CampaignOptions } from '@/lib/campaigns/types';

const m = vi.hoisted(() => ({ get: vi.fn(), cancel: vi.fn(), copy: vi.fn(), push: vi.fn(), onChange: vi.fn() }));
vi.mock('@/lib/campaigns/api', () => ({ campaigns: { get: m.get, cancel: m.cancel, copy: m.copy } }));
vi.mock('@/lib/consult/api', () => ({ errorMessage: () => 'Something went wrong' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: m.push }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const { CampaignDetail } = await import('./CampaignDetail');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const OPTIONS: CampaignOptions = {
    links: { home: 'Home', wallet: 'Wallet' },
    settings: { dailyCap: 1, weeklyCap: 3, quietStart: '21:00', quietEnd: '09:00', minAppVersion: '1.1.0' },
    cities: [], promos: [], camps: [],
};
const campaign = (over: Partial<Campaign> = {}): Campaign => ({
    id: 'c1', name: 'Wallet nudge', kind: 'PROMOTIONAL', title: '₹150 is waiting in your wallet', body: 'Use it on any test.', link: 'wallet',
    audience: { walletMinRupees: 100, excludeRecentPayers: true }, textVersion: 1, testedVersion: 1, scheduledFor: '2026-12-03T05:00:00.000Z',
    expiresAt: '2026-12-06T05:00:00.000Z', status: 'SENT', createdById: 'a1', sentById: 'a1', copiedFromId: null, recipientCount: 1200,
    startedAt: '2026-12-03T05:00:00.000Z', finishedAt: '2026-12-03T05:10:00.000Z', cancelledAt: null, failure: null, createdAt: '', updatedAt: '',
    stats: { queued: 0, sent: 1000, delivered: 950, opened: 80, failed: 20, skipped: 180, skipReasons: { CAPPED: 150, OPTED_OUT: 30, REJECTED: 20 } },
    ...over,
});

const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
let root: ReturnType<typeof createRoot>;
async function render(c: Campaign) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<CampaignDetail campaign={c} options={OPTIONS} onChange={m.onChange} />));
}
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

describe('CampaignDetail', () => {
    it('shows the funnel, open rate and why people were skipped', async () => {
        await render(campaign());
        const funnel = document.querySelector('[data-testid=funnel]')!.textContent!;
        expect(funnel).toContain('Queued1,200');
        expect(funnel).toContain('Sent1,000');
        expect(funnel).toContain('Delivered95095%');
        expect(funnel).toContain('8% open rate');
        expect(text()).toContain('Not sent (200)');
        expect(text()).toContain('Daily or weekly offer cap reached150');
        expect(text()).toContain('Switched offers or updates off30');
        expect(text()).toContain('Expo refused the push (old or invalid phone token)20');
        expect(text()).toContain('Wallet ≥ ₹100');
        expect(button('Cancel')).toBeUndefined();
    });

    it('cancels a scheduled campaign after asking', async () => {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        m.cancel.mockResolvedValue({ stopped: 0, wasSending: false });
        m.get.mockResolvedValue(campaign({ status: 'CANCELLED' }));
        await render(campaign({ status: 'SCHEDULED', startedAt: null, finishedAt: null, recipientCount: null, stats: { queued: 0, sent: 0, delivered: 0, opened: 0, failed: 0, skipped: 0, skipReasons: {} } }));
        expect(text()).toContain('Nothing sent yet');
        await act(async () => button('Cancel')!.click());
        expect(m.cancel).toHaveBeenCalledWith('c1');
        expect(m.onChange).toHaveBeenCalledWith(expect.objectContaining({ status: 'CANCELLED' }));
    });

    it('copies into a new draft', async () => {
        m.copy.mockResolvedValue(campaign({ id: 'c2', status: 'DRAFT' }));
        await render(campaign());
        await act(async () => button('Make a copy')!.click());
        expect(m.push).toHaveBeenCalledWith('/super-admin/notifications/c2');
    });
});
