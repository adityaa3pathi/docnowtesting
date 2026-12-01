// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminMonthStatement, ContractVersion } from '@/lib/consult/settlement';

const m = vi.hoisted(() => ({
    payoutMonth: vi.fn(), closePayoutMonth: vi.fn(), markPayoutPaid: vi.fn(), addPayoutAdjustment: vi.fn(),
    contracts: vi.fn(), setContract: vi.fn(), correctContract: vi.fn(), replace: vi.fn(),
}));
vi.mock('@/lib/consult/api', () => ({
    admin: {
        payoutMonth: m.payoutMonth, closePayoutMonth: m.closePayoutMonth, markPayoutPaid: m.markPayoutPaid, addPayoutAdjustment: m.addPayoutAdjustment,
        contracts: m.contracts, setContract: m.setContract, correctContract: m.correctContract,
    },
    errorMessage: (e: { message?: string }) => e?.message ?? 'Something went wrong',
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: m.replace }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const { DoctorPayout } = await import('./DoctorPayout');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const text = () => document.body.textContent ?? '';
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const buttons = (label: string) => Array.from(document.querySelectorAll('button')).filter((b) => b.textContent?.trim() === label);
const button = (label: string) => buttons(label)[0];
const dialogButton = (label: string) => Array.from(document.querySelectorAll('[role=dialog] button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const nativeValue = (el: HTMLElement) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
async function fill(id: string, value: string) {
    const el = byId<HTMLInputElement>(id);
    await act(async () => {
        nativeValue(el).call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

let root: ReturnType<typeof createRoot>;
async function render(month = '2026-11') {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<DoctorPayout doctorId="d1" initialMonth={month} />));
    await flush();
}
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

const DOCTOR = { id: 'd1', displayName: 'Dr Meera Rao' };
const commission = { model: 'COMMISSION' as const, commissionBps: 2000, payrollBasis: null, monthlySalaryPaise: null, hourlyRatePaise: null, subscriptionFeePaise: null, includedConsults: null, extraConsultPaise: null };
const totals = { consultCount: 1, earningsPaise: 40_000, penaltiesPaise: 0, payrollPaise: 0, subscriptionPaise: 0, adjustmentsPaise: 0, carryInPaise: 0, totalPaise: 40_000, payablePaise: 40_000, carryOutPaise: 0 };
const open = (over: Partial<AdminMonthStatement> = {}): AdminMonthStatement => ({
    doctor: DOCTOR, month: '2026-11', status: 'OPEN', closable: true, earlierMonthOpen: false, firstOpenMonth: null, beforeStart: false, settlement: null,
    contract: commission, totals, entries: [], planned: [], usage: null, ...over,
});
const settlement = (over: object = {}) => ({
    id: 's1', status: 'CLOSED' as const, periodStart: '', periodEnd: '', closedAt: '2026-12-02T05:00:00Z', paidAt: null, paidReference: null, paidMarkedAt: null, ...totals, ...over,
});
const firstContract: ContractVersion = { ...commission, id: 'k1', effectiveFrom: '1970-01-01T00:00:00.000Z', startsAt: '2026-11-01T03:30:00Z' };

beforeEach(() => {
    for (const fn of Object.values(m)) fn.mockReset();
    m.contracts.mockResolvedValue({ contracts: [firstContract] });
});

describe('Doctor payout drill-down', () => {
    it('closes a closable month only after a confirm that shows the totals', async () => {
        m.payoutMonth.mockResolvedValue(open());
        m.closePayoutMonth.mockResolvedValue(settlement());
        await render();
        await act(async () => button('Close month')!.click());
        expect(document.querySelector('[role=dialog]')?.textContent).toContain('₹400');
        expect(m.closePayoutMonth).not.toHaveBeenCalled();
        await act(async () => dialogButton('Close month')!.click());
        await flush();
        expect(m.closePayoutMonth).toHaveBeenCalledWith('d1', '2026-11');
    });

    it('warns that months close in order and blocks Close month', async () => {
        m.payoutMonth.mockResolvedValue(open({ earlierMonthOpen: true, firstOpenMonth: '2026-10' }));
        await render();
        expect(text()).toContain('Close October 2026 first');
        expect(button('Close month')!.disabled).toBe(true);
        await act(async () => button('Go to October 2026')!.click());
        expect(m.replace).toHaveBeenCalledWith('/super-admin/consult-payouts/d1?month=2026-10', { scroll: false });
    });

    it('marks a closed month paid with a reference and date; a nothing-due month says so', async () => {
        m.payoutMonth.mockResolvedValue(open({ status: 'CLOSED', closable: false, totals: null, settlement: settlement() }));
        m.markPayoutPaid.mockResolvedValue(settlement({ status: 'PAID' }));
        await render();
        expect(text()).toContain('Closed, awaiting transfer');
        await act(async () => button('Mark paid')!.click());
        expect(dialogButton('Mark paid')!.disabled).toBe(true);
        await fill('paid-ref', 'UTR777');
        // The earliest allowed day: the 1st after the month (today is never before it here).
        await fill('paid-on', '2026-12-01');
        await act(async () => dialogButton('Mark paid')!.click());
        await flush();
        expect(m.markPayoutPaid).toHaveBeenCalledWith('d1', '2026-11', { reference: 'UTR777', paidOn: '2026-12-01' });

        await act(async () => root.unmount());
        m.payoutMonth.mockResolvedValue(open({ status: 'PAID', closable: false, totals: null, settlement: settlement({ status: 'PAID', paidAt: '2026-12-02T05:00:00Z', paidReference: 'NOTHING_DUE', payablePaise: 0 }) }));
        await render();
        expect(text()).toContain('Nothing to pay');
        expect(button('Mark paid')).toBeUndefined();
    });

    it('an adjustment uses one request id per dialog: a double click sends the same id', async () => {
        m.payoutMonth.mockResolvedValue(open());
        let release: () => void = () => {};
        m.addPayoutAdjustment.mockImplementation(() => new Promise((r) => { release = () => r({}); }));
        await render();
        await act(async () => button('Add adjustment')!.click());
        await act(async () => (document.querySelectorAll('input[name=adj-direction]')[1] as HTMLInputElement).click());
        await fill('adj-amount', '150.50');
        const reason = byId<HTMLTextAreaElement>('adj-reason');
        await act(async () => {
            nativeValue(reason).call(reason, 'Late doctor refund taken back');
            reason.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const submit = dialogButton('Add adjustment')!;
        await act(async () => { submit.click(); submit.click(); });
        await act(async () => release());
        await flush();
        const ids = m.addPayoutAdjustment.mock.calls.map((c) => c[1].requestId);
        expect(m.addPayoutAdjustment.mock.calls[0]).toEqual(['d1', { amountPaise: -15_050, reason: 'Late doctor refund taken back', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
        expect(new Set(ids).size).toBe(1);

        // A new dialog is a new request.
        m.addPayoutAdjustment.mockResolvedValue({});
        await act(async () => button('Add adjustment')!.click());
        await fill('adj-amount', '10');
        const r2 = byId<HTMLTextAreaElement>('adj-reason');
        await act(async () => {
            nativeValue(r2).call(r2, 'Bonus');
            r2.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => dialogButton('Add adjustment')!.click());
        await flush();
        const last = m.addPayoutAdjustment.mock.calls.at(-1)!;
        expect(last[1]).toMatchObject({ amountPaise: 1_000 });
        expect(last[1].requestId).not.toBe(ids[0]);
    });

    it('the contract form shows only the chosen model and sends paise; change and correct say when they apply', async () => {
        m.payoutMonth.mockResolvedValue(open());
        m.setContract.mockResolvedValue({});
        await render();
        expect(text()).toContain('Commission 20%');
        expect(text()).toContain('covers earlier unsettled consults');
        await act(async () => button('Change terms')!.click());
        expect(document.querySelector('[role=dialog]')?.textContent).toMatch(/apply from 1 /);
        expect(byId('k-commission')).not.toBeNull();
        expect(byId('k-salary')).toBeNull();
        await act(async () => (document.querySelector('input[value=SUBSCRIPTION]') as HTMLInputElement).click());
        expect(byId('k-commission')).toBeNull();
        await fill('k-fee', '2,000');
        await fill('k-included', '20');
        await fill('k-extra', '100');
        await act(async () => dialogButton('Save contract')!.click());
        await flush();
        expect(m.setContract).toHaveBeenCalledWith('d1', { model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 });

        await act(async () => button('Correct a mistake')!.click());
        expect(document.querySelector('[role=dialog]')?.textContent).toContain('re-priced');
        expect(document.querySelector('[role=dialog]')?.textContent).toContain('Refused once one of this contract');
    });

    it('a month before the doctor\'s payouts start says there is nothing to settle', async () => {
        m.payoutMonth.mockResolvedValue(open({ closable: false, beforeStart: true, firstOpenMonth: '2026-11', month: '2026-09' }));
        await render('2026-09');
        expect(text()).toContain('Nothing to settle: this doctor\'s payouts start in November 2026.');
        expect(button('Close month')).toBeUndefined();
        expect(text()).not.toContain('Set this doctor');
    });

    it('a doctor with no contract: the first one applies now and covers past consults', async () => {
        m.contracts.mockResolvedValue({ contracts: [] });
        m.payoutMonth.mockResolvedValue(open({ contract: null, closable: false }));
        await render('2026-10');
        expect(button('Close month')).toBeUndefined();
        await act(async () => button('Set contract')!.click());
        expect(document.querySelector('[role=dialog]')?.textContent).toContain('applies now and covers all their past consults');
        expect(button('Correct a mistake')).toBeUndefined();
    });
});
