import { describe, expect, it } from 'vitest';
import {
    bpsToPercentText, contractFormToInput, contractInWords, contractToForm, dayAfterMonth, hoursText, istMonth, money, monthName, newRequestId, paiseToRupeesText,
    percentToBps, recentMonths, rowLabel, rupeesToPaise, shiftMonth, signedMoney, statementCsv, statusText,
    type ContractTerms, type DoctorMonth,
} from './settlement';

const terms = (k: Partial<ContractTerms> & Pick<ContractTerms, 'model'>): ContractTerms => ({
    commissionBps: null, payrollBasis: null, monthlySalaryPaise: null, hourlyRatePaise: null,
    subscriptionFeePaise: null, includedConsults: null, extraConsultPaise: null, ...k,
});

describe('settlement money', () => {
    it('formats paise with ₹, Indian grouping and a clear minus', () => {
        expect(money(3_000_000)).toBe('₹30,000');
        expect(money(1_234_567_89)).toBe('₹12,34,567.89');
        expect(money(-20_000)).toBe('−₹200');
        expect(money(0)).toBe('₹0');
        expect(money(49_950)).toBe('₹499.50');
        expect(money(-1_250)).toBe('−₹12.50');
        expect(signedMoney(40_000)).toBe('+₹400');
        expect(signedMoney(-35_000)).toBe('−₹350');
    });
    it('reads rupees typed by a person into whole paise, without float error', () => {
        expect(rupeesToPaise('30,000')).toBe(3_000_000);
        expect(rupeesToPaise('₹ 499.5')).toBe(49_950);
        expect(rupeesToPaise('0.29')).toBe(29);
        expect(rupeesToPaise('1.005')).toBeNull();
        expect(rupeesToPaise('-5')).toBeNull();
        expect(rupeesToPaise('')).toBeNull();
        expect(rupeesToPaise('abc')).toBeNull();
        expect(paiseToRupeesText(49_950)).toBe('499.50');
        expect(paiseToRupeesText(3_000_000)).toBe('30000');
    });
    it('turns percent into basis points and back', () => {
        expect(percentToBps('20')).toBe(2000);
        expect(percentToBps('12.5')).toBe(1250);
        expect(percentToBps('2.2')).toBe(220);
        expect(percentToBps('0.05')).toBe(5);
        expect(percentToBps('1.234')).toBeNull();
        expect(bpsToPercentText(2000)).toBe('20');
        expect(bpsToPercentText(1250)).toBe('12.5');
        expect(bpsToPercentText(5)).toBe('0.05');
    });
});

describe('contracts in words', () => {
    it('says each model plainly', () => {
        expect(contractInWords(terms({ model: 'COMMISSION', commissionBps: 2000 }))).toBe('Commission 20%');
        expect(contractInWords(terms({ model: 'PAYROLL', payrollBasis: 'MONTHLY', monthlySalaryPaise: 3_000_000 }))).toBe('Salary ₹30,000/month');
        expect(contractInWords(terms({ model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: 50_000 }))).toBe('₹500/hour online');
        expect(contractInWords(terms({ model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 })))
            .toBe('₹2,000 for 20 consults, ₹100 per extra');
        expect(contractInWords(null)).toBe('No contract yet');
    });
});

describe('row labels', () => {
    const base = { feePaise: null, gatewayPaise: null, penaltyNumber: null, quantity: null, note: null };
    it('explains a consult by model', () => {
        expect(rowLabel({ ...base, kind: 'CONSULT_EARNING', amountPaise: 40_000, feePaise: 50_000 }, 'COMMISSION').detail).toBe('Fee ₹500 less ₹100 commission');
        expect(rowLabel({ ...base, kind: 'CONSULT_EARNING', amountPaise: 48_702, feePaise: 50_000, gatewayPaise: 1_298 }, 'SUBSCRIPTION').detail).toBe('Fee ₹500 less ₹12.98 card charges');
        expect(rowLabel({ ...base, kind: 'CONSULT_EARNING', amountPaise: 0, feePaise: 50_000 }, 'PAYROLL').detail).toBe('Fee ₹500, covered by your pay');
        // A row priced under other terms (a late row, or a month after a change) is explained by its own model.
        expect(rowLabel({ ...base, kind: 'CONSULT_EARNING', amountPaise: 40_000, feePaise: 50_000, model: 'COMMISSION' }, 'SUBSCRIPTION').detail).toBe('Fee ₹500 less ₹100 commission');
    });
    it('numbers penalties and reads month-end rows', () => {
        expect(rowLabel({ ...base, kind: 'NO_SHOW_PENALTY', amountPaise: -20_000, penaltyNumber: 2 })).toEqual({ label: 'No-show penalty', detail: '2nd no-show that month' });
        expect(rowLabel({ ...base, kind: 'NO_SHOW_PENALTY', amountPaise: -35_000, penaltyNumber: 3 }).detail).toBe('3rd no-show that month');
        expect(rowLabel({ ...base, kind: 'NO_SHOW_PENALTY', amountPaise: -35_000, penaltyNumber: 11 }).detail).toBe('11th no-show that month');
        expect(rowLabel({ ...base, kind: 'PAYROLL', amountPaise: 1, quantity: 45_000, note: 'Hours online' })).toEqual({ label: 'Hours online', detail: '12 h 30 min' });
        expect(rowLabel({ ...base, kind: 'PAYROLL', amountPaise: 1, quantity: 11, note: 'Monthly salary (11 of 30 days)' })).toEqual({ label: 'Monthly salary', detail: '11 of 30 days' });
        expect(rowLabel({ ...base, kind: 'PAYROLL', amountPaise: 1, quantity: 30, note: 'Monthly salary' })).toEqual({ label: 'Monthly salary', detail: undefined });
        expect(rowLabel({ ...base, kind: 'ADJUSTMENT', amountPaise: 1, note: 'Waived penalty' })).toEqual({ label: 'Adjustment', detail: 'Waived penalty' });
        expect(rowLabel({ ...base, kind: 'ADJUSTMENT', amountPaise: 1, note: 'Contract corrected' }).label).toBe('Correction to your pay terms');
        expect(hoursText(59)).toBe('0 min');
        expect(hoursText(7200)).toBe('2 h');
    });
});

describe('months and status', () => {
    it('works in IST calendar months', () => {
        expect(istMonth(new Date('2026-11-30T18:29:00Z'))).toBe('2026-11');
        expect(istMonth(new Date('2026-11-30T18:30:00Z'))).toBe('2026-12');
        expect(shiftMonth('2026-12', 1)).toBe('2027-01');
        expect(shiftMonth('2026-01', -1)).toBe('2025-12');
        expect(recentMonths('2027-01', 3)).toEqual(['2027-01', '2026-12', '2026-11']);
        expect(monthName('2026-11')).toBe('November 2026');
        expect(dayAfterMonth('2026-12')).toBe('2027-01-01');
    });
    it('labels each status, and a nothing-due month plainly', () => {
        expect(statusText('OPEN', null).label).toBe('Open (estimate)');
        expect(statusText('CLOSED', null).label).toBe('Closed, awaiting transfer');
        expect(statusText('PAID', { paidAt: '2026-12-01T18:30:00Z', reference: 'UTR1' }).label).toBe('Paid on 2 Dec 2026');
        expect(statusText('PAID', { paidAt: '2026-12-01T18:30:00Z', reference: 'NOTHING_DUE' }).label).toBe('Closed, nothing to pay');
    });
    it('makes a new UUID per call', () => {
        const a = newRequestId();
        expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(newRequestId()).not.toBe(a);
    });
});

describe('statement CSV', () => {
    const month: DoctorMonth = {
        month: '2026-11',
        status: 'OPEN',
        contract: terms({ model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 }),
        totals: { consultCount: 1, earningsPaise: 48_702, penaltiesPaise: -20_000, payrollPaise: 0, subscriptionPaise: -200_000, adjustmentsPaise: 0, carryInPaise: 0, totalPaise: -171_298, payablePaise: 0, carryOutPaise: -171_298 },
        paid: null,
        entries: [
            { id: '1', kind: 'CONSULT_EARNING', eventAt: '2026-11-05T05:00:00Z', amountPaise: 48_702, consultationId: 'c', feePaise: 50_000, gatewayPaise: 1_298, penaltyNumber: null, quantity: null, note: null },
            { id: '2', kind: 'ADJUSTMENT', eventAt: '2026-11-30T19:00:00Z', amountPaise: 1, consultationId: null, feePaise: null, gatewayPaise: null, penaltyNumber: null, quantity: null, note: '=HYPERLINK("x")' },
        ],
        planned: [{ kind: 'SUBSCRIPTION_FEE', amountPaise: -200_000, quantity: 20, note: 'Subscription, 20 consults' }],
        usage: { used: 1, included: 20 },
    };
    it('has the terms, rows in rupees, estimates marked and totals', () => {
        const csv = statementCsv(month, 'Dr "Meera" Rao');
        expect(csv).toContain('"Doctor","Dr ""Meera"" Rao"');
        expect(csv).toContain('"Pay terms","₹2,000 for 20 consults, ₹100 per extra"');
        expect(csv).toContain('"Plan consults","used 1 of 20"');
        expect(csv).toContain('"2026-11-05","Consultation","Fee ₹500 less ₹12.98 card charges",487.02');
        // The adjustment happened after IST midnight: 1 Dec IST.
        expect(csv).toContain('"2026-12-01","Adjustment"');
        expect(csv).toContain('"Month end","Subscription fee (estimate)","Subscription, 20 consults",-2000.00');
        // A closed month's month-end rows are not dated the 1st.
        const closed = statementCsv({ ...month, status: 'CLOSED', planned: [], entries: [{ id: '3', kind: 'PAYROLL', eventAt: '2026-10-31T18:30:00Z', amountPaise: 3_000_000, consultationId: null, feePaise: null, gatewayPaise: null, penaltyNumber: null, quantity: 30, note: 'Monthly salary' }] }, 'Dr X');
        expect(closed).toContain('"Month end","Monthly salary","",30000.00');
        expect(csv).toContain('"Carried to next month",,,-1712.98');
    });
    it('never lets a cell start a spreadsheet formula', () => {
        const csv = statementCsv(month, '=cmd');
        expect(csv).toContain(`"'=cmd"`);
        expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
        expect(csv).not.toMatch(/(^|,)"=/m);
    });
});

describe('contract form', () => {
    const f = { kind: 'COMMISSION' as const, commission: '', salary: '', hourly: '', fee: '', included: '', extra: '' };
    it('sends only the chosen model, in paise and basis points', () => {
        expect(contractFormToInput({ ...f, kind: 'COMMISSION', commission: '20', salary: '999' })).toEqual({ input: { model: 'COMMISSION', commissionBps: 2000 } });
        expect(contractFormToInput({ ...f, kind: 'MONTHLY', salary: '30,000', commission: '20' })).toEqual({ input: { model: 'PAYROLL', payrollBasis: 'MONTHLY', monthlySalaryPaise: 3_000_000 } });
        expect(contractFormToInput({ ...f, kind: 'HOURLY', hourly: '500' })).toEqual({ input: { model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: 50_000 } });
        expect(contractFormToInput({ ...f, kind: 'SUBSCRIPTION', fee: '2000', included: '20', extra: '100' }))
            .toEqual({ input: { model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 } });
    });
    it('names the field that is wrong', () => {
        expect(contractFormToInput({ ...f, commission: '120' })).toMatchObject({ field: 'commission' });
        expect(contractFormToInput({ ...f, kind: 'MONTHLY', salary: '30k' })).toMatchObject({ field: 'salary' });
        expect(contractFormToInput({ ...f, kind: 'SUBSCRIPTION', fee: '2000', included: '2.5', extra: '100' })).toMatchObject({ field: 'included' });
    });
    it('round-trips a saved contract into the form', () => {
        const k = terms({ model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: 49_950 });
        expect(contractFormToInput(contractToForm(k))).toEqual({ input: { model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: 49_950 } });
        expect(contractToForm(terms({ model: 'COMMISSION', commissionBps: 1250 })).commission).toBe('12.5');
    });
});
