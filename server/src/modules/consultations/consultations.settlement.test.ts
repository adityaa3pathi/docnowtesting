/** P13 settlement maths: months, proration, the gateway charge, shares, penalties, totals. */
import { describe, expect, it } from 'vitest';
import {
    consultSplit, contractForMonth, contractInputSchema, coveredDays, DEFAULT_SETTLEMENT_SETTINGS as S, gatewayCharge,
    monthKey, monthStart, nextMonth, parseMonth, penaltyFor, settlementSettingsSchema, totalsFor,
} from './consultations.settlement';

const ist = (s: string) => new Date(`${s}+05:30`);

describe('IST months', () => {
    it('puts an instant in its IST month, across the UTC boundary', () => {
        // 30 Nov 20:00 UTC is 1 Dec 01:30 IST.
        expect(monthKey(new Date('2026-11-30T20:00:00Z'))).toBe('2026-12');
        expect(monthStart(new Date('2026-11-30T20:00:00Z')).toISOString()).toBe('2026-11-30T18:30:00.000Z');
        expect(monthKey(ist('2026-11-30T23:59:59'))).toBe('2026-11');
    });
    it('steps months, including December to January and February', () => {
        expect(monthKey(nextMonth(parseMonth('2026-12')))).toBe('2027-01');
        expect(monthKey(nextMonth(parseMonth('2027-01')))).toBe('2027-02');
        expect(monthKey(nextMonth(parseMonth('2027-02')))).toBe('2027-03');
    });
    it('refuses a malformed month', () => {
        expect(() => parseMonth('2026-13')).toThrow();
        expect(() => parseMonth('2026-1')).toThrow();
    });
});

describe('proration by IST days', () => {
    const start = parseMonth('2026-12');
    const end = nextMonth(start);
    it('covers the whole month when it started earlier', () => {
        expect(coveredDays(start, end, new Date(0))).toEqual({ days: 31, of: 31 });
    });
    it('counts the start day and every day after it', () => {
        // The example sent to the owner: from the 20th, 12 of 31 days.
        expect(coveredDays(start, end, ist('2026-12-20T15:00:00'))).toEqual({ days: 12, of: 31 });
        expect(coveredDays(start, end, ist('2026-12-31T23:00:00'))).toEqual({ days: 1, of: 31 });
    });
    it('covers nothing when it starts after the month', () => {
        expect(coveredDays(start, end, ist('2027-01-01T00:00:00'))).toEqual({ days: 0, of: 31 });
    });
});

describe('gateway charge (2.2% + 18% GST of the card part)', () => {
    it('charges a ₹500 card payment ₹12.98', () => {
        // 2.2% of ₹500 = ₹11.00, GST 18% = ₹1.98.
        expect(gatewayCharge(50_000, S)).toBe(1_298);
    });
    it('charges nothing for nothing on the card', () => {
        expect(gatewayCharge(0, S)).toBe(0);
    });
    it('rounds each step half up', () => {
        // 2.2% of 101 paise = 2.222 → 2; GST on 2 = 0.36 → 0.
        expect(gatewayCharge(101, S)).toBe(2);
    });
});

describe('one consult split', () => {
    const commission = { model: 'COMMISSION' as const, commissionBps: 2000 };
    it('₹500 at 20% gives the doctor ₹400 (the sheet example); DocNow pays the charge', () => {
        const r = consultSplit({ feePaise: 50_000, discountPaise: 0, cardPaise: 50_000 }, commission, S);
        expect(r).toEqual({ gatewayPaise: 1_298, doctorPaise: 40_000, docnowPaise: 10_000 - 1_298 });
    });
    it('a ₹100 promo is DocNow\'s: the doctor still gets ₹400', () => {
        const r = consultSplit({ feePaise: 50_000, discountPaise: 10_000, cardPaise: 40_000 }, commission, S);
        expect(r.doctorPaise).toBe(40_000);
        expect(r.docnowPaise).toBe(40_000 - gatewayCharge(40_000, S) - 40_000);
    });
    it('the wallet part carries no charge', () => {
        const r = consultSplit({ feePaise: 50_000, discountPaise: 0, cardPaise: 0 }, commission, S);
        expect(r).toEqual({ gatewayPaise: 0, doctorPaise: 40_000, docnowPaise: 10_000 });
    });
    it('payroll: DocNow keeps the fee and pays the charge', () => {
        const r = consultSplit({ feePaise: 50_000, discountPaise: 0, cardPaise: 50_000 }, { model: 'PAYROLL', commissionBps: null }, S);
        expect(r).toEqual({ gatewayPaise: 1_298, doctorPaise: 0, docnowPaise: 50_000 - 1_298 });
    });
    it('subscription: the doctor keeps the fee less the charge; DocNow pays only the promo', () => {
        const r = consultSplit({ feePaise: 50_000, discountPaise: 10_000, cardPaise: 40_000 }, { model: 'SUBSCRIPTION', commissionBps: null }, S);
        expect(r.doctorPaise).toBe(50_000 - gatewayCharge(40_000, S));
        expect(r.docnowPaise).toBe(-10_000);
    });
});

describe('no-show penalties', () => {
    it('₹200 for the 1st and 2nd, ₹350 after, flagged from the 6th', () => {
        const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => penaltyFor(n, S));
        expect(rows.map((r) => r.amountPaise)).toEqual([20_000, 20_000, 35_000, 35_000, 35_000, 35_000, 35_000]);
        expect(rows.map((r) => r.removalFlag)).toEqual([false, false, false, false, false, true, true]);
    });
});

describe('month totals', () => {
    it('adds every kind and the carry; a negative month pays nothing and carries the rest', () => {
        const t = totalsFor([
            { kind: 'CONSULT_EARNING', amountPaise: 40_000 },
            { kind: 'NO_SHOW_PENALTY', amountPaise: -20_000 },
            { kind: 'SUBSCRIPTION_FEE', amountPaise: -200_000 },
            { kind: 'ADJUSTMENT', amountPaise: 5_000 },
        ], -1_000);
        expect(t).toMatchObject({ consultCount: 1, earningsPaise: 40_000, penaltiesPaise: -20_000, subscriptionPaise: -200_000, adjustmentsPaise: 5_000, carryInPaise: -1_000, totalPaise: -176_000, payablePaise: 0, carryOutPaise: -176_000 });
    });
    it('a positive month pays it all and carries nothing', () => {
        expect(totalsFor([{ kind: 'PAYROLL', amountPaise: 100_000 }], -30_000)).toMatchObject({ totalPaise: 70_000, payablePaise: 70_000, carryOutPaise: 0 });
    });
});

describe('contracts', () => {
    it('picks the latest version in force at the month start', () => {
        const a = { id: 'a', effectiveFrom: new Date(0) };
        const b = { id: 'b', effectiveFrom: parseMonth('2027-01') };
        expect(contractForMonth([a, b], parseMonth('2026-12'))?.id).toBe('a');
        expect(contractForMonth([a, b], parseMonth('2027-01'))?.id).toBe('b');
        expect(contractForMonth([b], parseMonth('2026-12'))).toBeNull();
    });
    it('needs the numbers of its model', () => {
        expect(contractInputSchema.safeParse({ model: 'COMMISSION', commissionBps: 2000 }).success).toBe(true);
        expect(contractInputSchema.safeParse({ model: 'COMMISSION', commissionBps: 12_000 }).success).toBe(false);
        expect(contractInputSchema.safeParse({ model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: 50_000 }).success).toBe(true);
        expect(contractInputSchema.safeParse({ model: 'PAYROLL', payrollBasis: 'HOURLY', monthlySalaryPaise: 50_000 }).success).toBe(false);
        expect(contractInputSchema.safeParse({ model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20 }).success).toBe(false);
        expect(contractInputSchema.safeParse({ model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 }).success).toBe(true);
        expect(contractInputSchema.safeParse({ model: 'COMMISSION', commissionBps: 20.5 }).success).toBe(false);
    });
});

describe('settings', () => {
    it('defaults to the owner\'s numbers and no GSTIN', () => {
        expect(S).toEqual({ gatewayFeeBps: 220, gatewayGstBps: 1800, penaltyFirstPaise: 20_000, penaltyFirstCount: 2, penaltyLaterPaise: 35_000, removalAfter: 5, docnowGstin: null });
    });
    it('checks a GSTIN\'s shape', () => {
        expect(settlementSettingsSchema.safeParse({ docnowGstin: '27AAPFU0939F1ZV' }).success).toBe(true);
        expect(settlementSettingsSchema.safeParse({ docnowGstin: 'bad' }).success).toBe(false);
    });
});
