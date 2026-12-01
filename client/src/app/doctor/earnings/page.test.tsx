// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DoctorMonth } from '@/lib/consult/settlement';
import { istMonth, shiftMonth } from '@/lib/consult/settlement';

const m = vi.hoisted(() => ({ earnings: vi.fn() }));
vi.mock('@/lib/consult/api', () => ({
    doctor: { earnings: m.earnings },
    errorMessage: (e: { message?: string }) => e?.message ?? 'Something went wrong',
}));
vi.mock('@/components/doctor/DoctorContext', () => ({ useDoctor: () => ({ doctor: { displayName: 'Dr Meera Rao' } }) }));

const { default: DoctorEarningsPage } = await import('./page');

const blobs: Blob[] = [];
beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    URL.createObjectURL = (b: Blob) => { blobs.push(b); return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    // jsdom cannot follow a download link.
    HTMLAnchorElement.prototype.click = () => {};
});

const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let root: ReturnType<typeof createRoot>;
async function render() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<DoctorEarningsPage />));
    await flush();
}
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

const totals = { consultCount: 2, earningsPaise: 97_404, penaltiesPaise: -20_000, payrollPaise: 0, subscriptionPaise: -200_000, adjustmentsPaise: 0, carryInPaise: 0, totalPaise: -122_596, payablePaise: 0, carryOutPaise: -122_596 };
const month = (over: Partial<DoctorMonth> = {}): DoctorMonth => ({
    month: istMonth(),
    status: 'OPEN',
    contract: { model: 'SUBSCRIPTION', commissionBps: null, payrollBasis: null, monthlySalaryPaise: null, hourlyRatePaise: null, subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 },
    totals,
    paid: null,
    entries: [
        { id: 'e1', kind: 'CONSULT_EARNING', eventAt: '2026-11-05T05:00:00Z', amountPaise: 48_702, consultationId: 'c1', feePaise: 50_000, gatewayPaise: 1_298, penaltyNumber: null, quantity: null, note: null },
        { id: 'e2', kind: 'NO_SHOW_PENALTY', eventAt: '2026-11-06T05:00:00Z', amountPaise: -20_000, consultationId: 'c2', feePaise: null, gatewayPaise: null, penaltyNumber: 2, quantity: null, note: null },
    ],
    planned: [{ kind: 'SUBSCRIPTION_FEE', amountPaise: -200_000, quantity: 20, note: 'Subscription, 20 consults' }],
    usage: { used: 2, included: 20 },
    ...over,
});

beforeEach(() => {
    m.earnings.mockReset();
    blobs.length = 0;
});

describe('Doctor Earnings page', () => {
    it('shows the open month as an estimate, the terms in words, penalties numbered and plan use', async () => {
        m.earnings.mockResolvedValue(month());
        await render();
        expect(m.earnings).toHaveBeenCalledWith(istMonth());
        expect(text()).toContain('Open (estimate)');
        expect(text()).toContain('₹2,000 for 20 consults, ₹100 per extra');
        expect(text()).toContain('2nd no-show that month');
        expect(text()).toContain('used 2 of 20');
        expect(text()).toContain('Subscription fee (estimate)');
        expect(text()).toContain('Payable (estimate)');
        expect(text()).toContain('−₹1,225.96');
        expect(text()).toContain('You owe this');
    });

    it('shows a paid month with its date and reference, and a nothing-due month plainly', async () => {
        const prev = shiftMonth(istMonth(), -1);
        m.earnings.mockImplementation(async (mo: string) => mo === prev
            ? month({ month: prev, status: 'PAID', paid: { paidAt: '2026-12-01T18:30:00Z', reference: 'UTR123' }, planned: [], totals: { ...totals, payablePaise: 50_000, carryOutPaise: 0 } })
            : month());
        await render();
        await act(async () => button('Previous month')!.click());
        await flush();
        expect(m.earnings).toHaveBeenLastCalledWith(prev);
        expect(text()).toContain('Paid on 2 Dec 2026');
        expect(text()).toContain('UTR123');
        expect(text()).not.toContain('(estimate)');

        m.earnings.mockResolvedValue(month({ status: 'PAID', paid: { paidAt: '2026-12-01T18:30:00Z', reference: 'NOTHING_DUE' }, planned: [] }));
        await act(async () => root.unmount());
        await render();
        expect(text()).toContain('Closed, nothing to pay');
        expect(text()).not.toContain('NOTHING_DUE');
    });

    it('downloads the month as a CSV statement', async () => {
        m.earnings.mockResolvedValue(month());
        await render();
        await act(async () => button('Download statement (CSV)')!.click());
        expect(blobs).toHaveLength(1);
        const csv = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsText(blobs[0]); });
        expect(csv).toContain('"Doctor","Dr Meera Rao"');
        expect(csv).toContain('No-show penalty');
    });
});
