/**
 * P13 S1: doctor settlement ledger (real Postgres). Earnings, no-show penalties, contracts, month
 * close with carry-forward, payroll and subscription month-end rows, idempotency, concurrency, and
 * who can read what.
 */
import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { consistencyViolations, describeDb, makeConsultation, makeDoctor, makePatient, makeSlot, makeUser, resetConsultData, testDb } from './test/db';
import { serve, tokenFor, useTestJwtSecret } from './test/http';

useTestJwtSecret();

const ist = (s: string) => new Date(`${s}+05:30`);
const NOV_DONE = ist('2026-12-02T10:00:00');

describeDb('doctor settlement ledger (real Postgres)', () => {
    let st: typeof import('./consultations.settlement');
    let adminApp: { url: string; close: () => Promise<void> };
    let doctorApp: { url: string; close: () => Promise<void> };
    let admin: { id: string };
    let booker: { userId: string; patientId: string };

    beforeAll(async () => {
        st = await import('./consultations.settlement');
        const routes = await import('./doctors.routes');
        adminApp = await serve('/admin/consult', routes.consultAdminRoutes);
        doctorApp = await serve('/doctors', routes.doctorRoutes);
    });
    afterAll(async () => {
        await adminApp?.close();
        await doctorApp?.close();
        await testDb?.$disconnect();
    });
    beforeEach(async () => {
        await resetConsultData();
        await testDb.systemConfig.deleteMany({ where: { key: 'consult_settlement' } });
        admin = await makeUser('SUPER_ADMIN');
        const u = await makeUser();
        const p = await makePatient(u.id);
        booker = { userId: u.id, patientId: p.id };
    });
    afterEach(async () => {
        expect(await consistencyViolations()).toEqual([]);
    });

    const db = () => testDb;

    type ConsultOpts = {
        startsAt: Date;
        status: 'COMPLETED' | 'NO_SHOW_PATIENT' | 'NO_SHOW_DOCTOR' | 'CANCELLED' | 'REFUNDED' | 'IN_PROGRESS';
        joined?: boolean;
        cardPaise?: number;
        walletPaise?: number;
        discountPaise?: number;
        cancelled?: boolean;
        doctorNoShowRefund?: boolean;
    };
    async function consult(doctorId: string, o: ConsultOpts) {
        const holdsSlot = !['CANCELLED', 'REFUNDED'].includes(o.status);
        const slot = await makeSlot(doctorId, 24 * 60, holdsSlot ? 'BOOKED' : 'AVAILABLE');
        const c = await makeConsultation({ ...booker, doctorId, slotId: slot.id, startsAt: o.startsAt, status: o.status });
        const card = o.cardPaise ?? 50_000;
        let confirmingPaymentId: string | null = null;
        let cardPaymentId: string | null = null;
        if (card > 0) {
            confirmingPaymentId = `pay_${randomUUID().slice(0, 14)}`;
            const p = await testDb.consultationPayment.create({ data: { consultationId: c.id, source: 'RAZORPAY', razorpayOrderId: `order_${c.id.slice(0, 8)}`, razorpayPaymentId: confirmingPaymentId, amountPaise: card, status: 'CAPTURED', capturedAt: o.startsAt } });
            cardPaymentId = p.id;
        }
        if (o.walletPaise) {
            await testDb.consultationPayment.create({ data: { consultationId: c.id, source: 'WALLET', amountPaise: o.walletPaise, status: 'CAPTURED', capturedAt: o.startsAt } });
        }
        // A booking that was never really paid for: the extra payment a duplicate would leave is not counted.
        const joined = o.joined ?? !['NO_SHOW_DOCTOR', 'CANCELLED'].includes(o.status);
        await testDb.consultation.update({
            where: { id: c.id },
            data: {
                confirmingPaymentId,
                walletPaise: o.walletPaise ?? 0,
                discountPaise: o.discountPaise ?? 0,
                doctorJoinedAt: joined ? new Date(o.startsAt.getTime() + 60_000) : null,
                endedAt: ['COMPLETED', 'NO_SHOW_PATIENT'].includes(o.status) ? new Date(o.startsAt.getTime() + 15 * 60_000) : null,
                cancelledAt: o.cancelled ? new Date(o.startsAt.getTime() - 3_600_000) : null,
            },
        });
        if (o.doctorNoShowRefund && cardPaymentId) {
            await testDb.consultationRefund.create({ data: { consultationId: c.id, paymentId: cardPaymentId, reason: 'DOCTOR_NO_SHOW', amountPaise: card, status: 'PROCESSED', receipt: `rf_${randomUUID().slice(0, 20)}` } });
        }
        return c;
    }

    const commission = { model: 'COMMISSION', commissionBps: 2000 };
    async function doctorWith(contract: object | null, at = ist('2026-11-01T09:00:00')) {
        const d = await makeDoctor();
        if (contract) await st.setContract(d.profile.id, contract, admin.id, { db: db(), now: at });
        return d;
    }
    const rows = (doctorId: string) => testDb.doctorLedgerEntry.findMany({ where: { doctorId }, orderBy: [{ eventAt: 'asc' }, { createdAt: 'asc' }] });

    // ── Earnings ────────────────────────────────────────

    it('commission: completed and patient no-show earn; cancelled and doctor no-show do not', async () => {
        const d = await doctorWith(commission);
        const done = await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        const noPatient = await consult(d.profile.id, { startsAt: ist('2026-11-06T10:00:00'), status: 'NO_SHOW_PATIENT', cardPaise: 0, walletPaise: 50_000 });
        await consult(d.profile.id, { startsAt: ist('2026-11-07T10:00:00'), status: 'CANCELLED', cancelled: true });
        // Refunded after a cancel (e.g. a tier refund): the doctor gets nothing, whatever the reason.
        await consult(d.profile.id, { startsAt: ist('2026-11-07T12:00:00'), status: 'REFUNDED', cancelled: true });
        await consult(d.profile.id, { startsAt: ist('2026-11-08T10:00:00'), status: 'IN_PROGRESS' });

        await st.syncDoctorLedger({ db: db() });
        const earned = (await rows(d.profile.id)).filter((r) => r.kind === 'CONSULT_EARNING');
        expect(earned.map((r) => r.consultationId)).toEqual([done.id, noPatient.id]);
        expect(earned[0]).toMatchObject({ amountPaise: 40_000, feePaise: 50_000, cardPaise: 50_000, gatewayPaise: 1_298, docnowPaise: 10_000 - 1_298, periodStart: st.parseMonth('2026-11') });
        // Paid from the wallet: no gateway charge.
        expect(earned[1]).toMatchObject({ amountPaise: 40_000, cardPaise: 0, gatewayPaise: 0, docnowPaise: 10_000 });
    });

    it('a promo is DocNow\'s: the doctor\'s share uses the full fee', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED', discountPaise: 10_000, cardPaise: 40_000 });
        await st.syncDoctorLedger({ db: db() });
        const [r] = await rows(d.profile.id);
        expect(r).toMatchObject({ amountPaise: 40_000, discountPaise: 10_000, gatewayPaise: 1_038, docnowPaise: 40_000 - 1_038 - 40_000 });
    });

    it('no contract: nothing is earned yet; the first contract then covers the earlier consults', async () => {
        const d = await doctorWith(null);
        const c = await consult(d.profile.id, { startsAt: ist('2026-10-20T10:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        expect(await rows(d.profile.id)).toEqual([]);
        await expect(st.closeMonth(d.profile.id, '2026-10', admin.id, { db: db(), now: NOV_DONE })).rejects.toThrow(/Nothing to settle/);

        await st.setContract(d.profile.id, commission, admin.id, { db: db(), now: ist('2026-11-25T10:00:00') });
        await st.syncDoctorLedger({ db: db() });
        expect((await rows(d.profile.id)).map((r) => [r.consultationId, r.amountPaise, r.periodStart.toISOString()])).toEqual([[c.id, 40_000, st.parseMonth('2026-10').toISOString()]]);
    });

    it('a sync run many times at once writes each row once', async () => {
        const d = await doctorWith(commission);
        for (let i = 0; i < 5; i++) await consult(d.profile.id, { startsAt: ist(`2026-11-1${i}T10:00:00`), status: 'COMPLETED' });
        for (let i = 0; i < 3; i++) await consult(d.profile.id, { startsAt: ist(`2026-11-2${i}T10:00:00`), status: 'NO_SHOW_DOCTOR' });
        await Promise.all([1, 2, 3, 4].map(() => st.syncDoctorLedger({ db: db() })));
        const all = await rows(d.profile.id);
        expect(all.filter((r) => r.kind === 'CONSULT_EARNING')).toHaveLength(5);
        const penalties = all.filter((r) => r.kind === 'NO_SHOW_PENALTY');
        expect(penalties.map((p) => p.penaltyNumber).sort()).toEqual([1, 2, 3]);
        expect(await st.syncDoctorLedger({ db: db() })).toEqual({ earnings: 0, penalties: 0 });
    });

    // ── Penalties ───────────────────────────────────────

    it('no-shows: ₹200, ₹200, then ₹350; flagged from the 6th; a new month starts again', async () => {
        const d = await doctorWith(commission);
        for (let i = 1; i <= 7; i++) await consult(d.profile.id, { startsAt: ist(`2026-11-${String(i).padStart(2, '0')}T10:00:00`), status: 'NO_SHOW_DOCTOR' });
        // The 8th was refunded as a doctor no-show after the patient gave up: still never joined.
        await consult(d.profile.id, { startsAt: ist('2026-12-01T10:00:00'), status: 'REFUNDED', doctorNoShowRefund: true, cancelled: true, joined: false });
        // Joined late: not penalised.
        await consult(d.profile.id, { startsAt: ist('2026-11-20T10:00:00'), status: 'COMPLETED' });

        await st.syncDoctorLedger({ db: db() });
        const pen = (await rows(d.profile.id)).filter((r) => r.kind === 'NO_SHOW_PENALTY');
        expect(pen.map((p) => [p.penaltyNumber, p.amountPaise, p.removalFlag])).toEqual([
            [1, -20_000, false], [2, -20_000, false], [3, -35_000, false], [4, -35_000, false], [5, -35_000, false], [6, -35_000, true], [7, -35_000, true],
            [1, -20_000, false],
        ]);
    });

    it('penalty amounts come from the saved settings', async () => {
        await st.saveSettlementSettings({ penaltyFirstPaise: 10_000, penaltyFirstCount: 1, penaltyLaterPaise: 50_000 }, admin.id, db());
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-01T10:00:00'), status: 'NO_SHOW_DOCTOR' });
        await consult(d.profile.id, { startsAt: ist('2026-11-02T10:00:00'), status: 'NO_SHOW_DOCTOR' });
        await st.syncDoctorLedger({ db: db() });
        expect((await rows(d.profile.id)).map((r) => r.amountPaise)).toEqual([-10_000, -50_000]);
        // An unreadable saved value falls back to the defaults instead of settling on it.
        await testDb.systemConfig.update({ where: { key: 'consult_settlement' }, data: { value: '{"gatewayFeeBps": -5' } });
        expect(await st.settlementSettings(db())).toEqual(st.DEFAULT_SETTLEMENT_SETTINGS);
    });

    // ── Closing months ──────────────────────────────────

    it('closes a month, locks it, and puts anything later into the next month', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await consult(d.profile.id, { startsAt: ist('2026-11-06T10:00:00'), status: 'NO_SHOW_DOCTOR' });

        await expect(st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: ist('2026-11-30T23:00:00') })).rejects.toThrow(/not over/);
        const s = (await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).settlement;
        expect(s).toMatchObject({ status: 'CLOSED', consultCount: 1, earningsPaise: 40_000, penaltiesPaise: -20_000, totalPaise: 20_000, payablePaise: 20_000, carryOutPaise: 0 });
        // Closing again returns the same row.
        const again = await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        expect([again.settlement.id, again.created]).toEqual([s.id, false]);

        // A November consult that only finished being settled after the close lands in December.
        const late = await consult(d.profile.id, { startsAt: ist('2026-11-30T23:50:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        const lateRow = await testDb.doctorLedgerEntry.findUniqueOrThrow({ where: { key: `earn:${late.id}` } });
        expect(lateRow.periodStart).toEqual(st.parseMonth('2026-12'));

        // The closed month and its rows cannot be changed.
        await expect(testDb.doctorSettlement.update({ where: { id: s.id }, data: { payablePaise: 1 } })).rejects.toThrow();
        await expect(testDb.doctorLedgerEntry.update({ where: { id: lateRow.id }, data: { amountPaise: 1 } })).rejects.toThrow(/append-only/);
        await expect(testDb.doctorLedgerEntry.delete({ where: { id: lateRow.id } })).rejects.toThrow(/append-only/);
        const nov = await st.monthStatement(d.profile.id, '2026-11', { db: db(), now: NOV_DONE });
        expect(nov.entries).toHaveLength(2);
    });

    it('months close in order', async () => {
        const d = await doctorWith(commission, ist('2026-10-10T09:00:00'));
        await consult(d.profile.id, { startsAt: ist('2026-10-15T10:00:00'), status: 'COMPLETED' });
        await consult(d.profile.id, { startsAt: ist('2026-11-15T10:00:00'), status: 'COMPLETED' });
        await expect(st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).rejects.toThrow(/Close 2026-10 first/);
        await st.closeMonth(d.profile.id, '2026-10', admin.id, { db: db(), now: NOV_DONE });
        await expect(st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).resolves.toMatchObject({ settlement: { consultCount: 1 }, created: true });
    });

    it('subscription: first month prorated, a short month carries its debt, extras charged', async () => {
        const d = await doctorWith({ model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 }, ist('2026-11-20T10:00:00'));
        // 2 consults in late November.
        await consult(d.profile.id, { startsAt: ist('2026-11-21T10:00:00'), status: 'COMPLETED' });
        await consult(d.profile.id, { startsAt: ist('2026-11-22T10:00:00'), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        const nov = (await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).settlement;
        // 11 of 30 days: fee ₹733.33 → 73_333, included 7. Earnings: ₹500 − ₹12.98, and ₹500 (wallet).
        expect(nov).toMatchObject({ earningsPaise: 50_000 - 1_298 + 50_000, subscriptionPaise: -73_333, payablePaise: 98_702 - 73_333, carryOutPaise: 0 });

        // December: a full ₹2,000 fee, 1 consult → negative, carried to January.
        await consult(d.profile.id, { startsAt: ist('2026-12-03T10:00:00'), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        const dec = (await st.closeMonth(d.profile.id, '2026-12', admin.id, { db: db(), now: ist('2027-01-02T10:00:00') })).settlement;
        expect(dec).toMatchObject({ subscriptionPaise: -200_000, totalPaise: -150_000, payablePaise: 0, carryOutPaise: -150_000, status: 'PAID', paidReference: 'NOTHING_DUE' });

        // January: 22 consults → 2 extra at ₹100; the December debt comes off.
        for (let i = 0; i < 22; i++) await consult(d.profile.id, { startsAt: new Date(ist('2027-01-05T10:00:00').getTime() + i * 3_600_000), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        const jan = (await st.closeMonth(d.profile.id, '2027-01', admin.id, { db: db(), now: ist('2027-02-01T10:00:00') })).settlement;
        expect(jan).toMatchObject({ consultCount: 22, earningsPaise: 22 * 50_000, subscriptionPaise: -200_000 - 20_000, carryInPaise: -150_000 });
        expect(jan.payablePaise).toBe(22 * 50_000 - 220_000 - 150_000);
    });

    it('payroll monthly: prorated first month; payroll hourly: time online only from the start', async () => {
        const monthly = await doctorWith({ model: 'PAYROLL', payrollBasis: 'MONTHLY', monthlySalaryPaise: 3_000_000 }, ist('2026-11-16T10:00:00'));
        await consult(monthly.profile.id, { startsAt: ist('2026-11-20T10:00:00'), status: 'COMPLETED' });
        const m = (await st.closeMonth(monthly.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).settlement;
        // 15 of 30 days of ₹30,000; the consult itself pays the doctor nothing.
        expect(m).toMatchObject({ consultCount: 1, earningsPaise: 0, payrollPaise: 1_500_000, payablePaise: 1_500_000 });

        const hourly = await doctorWith({ model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: 60_000 }, ist('2026-11-10T12:00:00'));
        const presence = (from: string, to: string) => testDb.doctorPresence.create({ data: { doctorId: hourly.profile.id, startedAt: ist(from), lastSeenAt: ist(to), endedAt: ist(to), endReason: 'OFF' } });
        await presence('2026-11-10T10:00:00', '2026-11-10T14:00:00'); // 2 h before the start, 2 h after
        await presence('2026-11-30T23:00:00', '2026-12-01T01:00:00'); // 1 h in November
        await presence('2026-11-15T09:00:00', '2026-11-15T09:30:00');
        const h = (await st.closeMonth(hourly.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).settlement;
        expect(h).toMatchObject({ payrollPaise: 60_000 * 3.5 });
        const row = await testDb.doctorLedgerEntry.findFirstOrThrow({ where: { doctorId: hourly.profile.id, kind: 'PAYROLL' } });
        expect(row.quantity).toBe(3.5 * 3600);
    });

    it('a contract edit applies from the next month; editing again replaces it', async () => {
        const d = await doctorWith(commission, ist('2026-11-01T09:00:00'));
        await st.setContract(d.profile.id, { model: 'COMMISSION', commissionBps: 3000 }, admin.id, { db: db(), now: ist('2026-11-15T09:00:00') });
        await st.setContract(d.profile.id, { model: 'COMMISSION', commissionBps: 2500 }, admin.id, { db: db(), now: ist('2026-11-16T09:00:00') });
        const ks = await st.listContracts(d.profile.id, db());
        expect(ks.map((k) => [k.commissionBps, k.effectiveFrom.toISOString()])).toEqual([[2000, new Date(0).toISOString()], [2500, st.parseMonth('2026-12').toISOString()]]);
        await consult(d.profile.id, { startsAt: ist('2026-11-20T10:00:00'), status: 'COMPLETED' });
        await consult(d.profile.id, { startsAt: ist('2026-12-02T10:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        expect((await rows(d.profile.id)).map((r) => r.amountPaise)).toEqual([40_000, 37_500]);
        // Fields from another model are refused, not dropped.
        await expect(st.setContract(d.profile.id, { model: 'COMMISSION', commissionBps: 2000, hourlyRatePaise: 1 }, admin.id, { db: db() })).rejects.toThrow();
    });

    it('marking paid: once, with a reference, not before the month ended', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await expect(st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR123', paidOn: '2026-12-01' }, admin.id, { db: db(), now: NOV_DONE })).rejects.toThrow(/Close the month/);
        await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        const now = ist('2026-12-06T10:00:00');
        await expect(st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR123', paidOn: '2026-11-29' }, admin.id, { db: db(), now })).rejects.toThrow(/before the month ended/);
        await expect(st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR123', paidOn: '2026-12-09' }, admin.id, { db: db(), now })).rejects.toThrow(/future/);
        const [a, b] = await Promise.all([
            st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR123', paidOn: '2026-12-05' }, admin.id, { db: db(), now }),
            st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR123', paidOn: '2026-12-05' }, admin.id, { db: db(), now }),
        ]);
        expect([a.status, b.status, a.paidReference]).toEqual(['PAID', 'PAID', 'UTR123']);
        await expect(st.markMonthPaid(d.profile.id, '2026-11', { reference: 'OTHER', paidOn: '2026-12-05' }, admin.id, { db: db(), now })).rejects.toThrow(/already marked paid/);
    });

    it('an adjustment racing a close lands in exactly one month', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        const adjNow = ist('2026-11-30T23:59:00'); // a November adjustment, sent as the month closes
        const requestId = randomUUID();
        const [{ settlement: s }, { entry: adj }] = await Promise.all([
            st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE }),
            st.addAdjustment(d.profile.id, { amountPaise: -5_000, reason: 'Late, share taken back', requestId }, admin.id, { db: db(), now: adjNow }),
        ]);
        const inNov = adj.periodStart.getTime() === st.parseMonth('2026-11').getTime();
        expect(s.totalPaise).toBe(inNov ? 35_000 : 40_000);
        if (!inNov) expect(adj.periodStart).toEqual(st.parseMonth('2026-12'));
        // A repeat of the same request writes nothing new.
        const again = await st.addAdjustment(d.profile.id, { amountPaise: -5_000, reason: 'Late, share taken back', requestId }, admin.id, { db: db(), now: adjNow });
        expect([again.entry.id, again.created]).toEqual([adj.id, false]);
        expect(await testDb.doctorLedgerEntry.count({ where: { kind: 'ADJUSTMENT' } })).toBe(1);
    });

    it('a first subscription contract set late charges no fee or extras for the months before it', async () => {
        const d = await doctorWith(null);
        for (let i = 0; i < 3; i++) await consult(d.profile.id, { startsAt: ist(`2026-11-1${i}T10:00:00`), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        await consult(d.profile.id, { startsAt: ist('2026-12-02T10:00:00'), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        await consult(d.profile.id, { startsAt: ist('2026-12-20T10:00:00'), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        await st.setContract(d.profile.id, { model: 'SUBSCRIPTION', subscriptionFeePaise: 310_000, includedConsults: 0, extraConsultPaise: 10_000 }, admin.id, { db: db(), now: ist('2026-12-17T10:00:00') });
        const nov = (await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: ist('2027-01-02T10:00:00') })).settlement;
        expect(nov).toMatchObject({ consultCount: 3, earningsPaise: 150_000, subscriptionPaise: 0 });
        // December: 15 of 31 days → ₹1,500; only the consult on the 20th counts against the plan (0 included).
        const dec = (await st.closeMonth(d.profile.id, '2026-12', admin.id, { db: db(), now: ist('2027-01-02T10:00:00') })).settlement;
        expect(dec).toMatchObject({ consultCount: 2, subscriptionPaise: -150_000 - 10_000 });
    });

    it('no-shows before any contract wait for the first one', async () => {
        const d = await doctorWith(null);
        await consult(d.profile.id, { startsAt: ist('2026-11-03T10:00:00'), status: 'NO_SHOW_DOCTOR' });
        await st.syncDoctorLedger({ db: db() });
        expect(await rows(d.profile.id)).toEqual([]);
        await st.setContract(d.profile.id, commission, admin.id, { db: db(), now: ist('2026-11-20T10:00:00') });
        await st.syncDoctorLedger({ db: db() });
        expect((await rows(d.profile.id)).map((r) => r.kind)).toEqual(['NO_SHOW_PENALTY']);
    });

    it('a debt carries only into the month right after the closed one', async () => {
        const d = await doctorWith(commission, ist('2026-10-01T09:00:00'));
        await consult(d.profile.id, { startsAt: ist('2026-10-03T10:00:00'), status: 'NO_SHOW_DOCTOR' });
        await st.closeMonth(d.profile.id, '2026-10', admin.id, { db: db(), now: NOV_DONE });
        await consult(d.profile.id, { startsAt: ist('2026-11-03T10:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        const nov = await st.monthStatement(d.profile.id, '2026-11', { db: db(), now: NOV_DONE });
        const dec = await st.monthStatement(d.profile.id, '2026-12', { db: db(), now: NOV_DONE });
        expect([nov.totals?.carryInPaise, nov.earlierMonthOpen]).toEqual([-20_000, false]);
        expect([dec.totals?.carryInPaise, dec.earlierMonthOpen]).toEqual([0, true]);
    });

    it('correcting a typo in the contract in force re-prices its earnings, until a month under it closes', async () => {
        const d = await doctorWith({ model: 'COMMISSION', commissionBps: 9000 });
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await consult(d.profile.id, { startsAt: ist('2026-11-06T10:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        const fix = await st.correctContract(d.profile.id, { model: 'COMMISSION', commissionBps: 900 }, admin.id, { db: db(), now: ist('2026-11-20T10:00:00') });
        expect(fix.repriced).toBe(2);
        // Correcting to the same terms again writes nothing more.
        expect((await st.correctContract(d.profile.id, { model: 'COMMISSION', commissionBps: 900 }, admin.id, { db: db(), now: ist('2026-11-20T11:00:00') })).repriced).toBe(0);
        const s = (await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).settlement;
        // ₹500 at 9%: ₹455 each.
        expect(s).toMatchObject({ earningsPaise: 10_000, adjustmentsPaise: 2 * (45_500 - 5_000), totalPaise: 91_000 });
        await expect(st.correctContract(d.profile.id, { model: 'COMMISSION', commissionBps: 1000 }, admin.id, { db: db(), now: ist('2026-12-03T10:00:00') })).rejects.toThrow(/already closed/);
    });

    it('refuses an impossible payment date', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        await expect(st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR1', paidOn: '2026-12-32' }, admin.id, { db: db(), now: ist('2027-01-10T10:00:00') })).rejects.toThrow(/real date/);
    });

    // ── What the screens read (P13 S2) ─────────────────

    it('a subscription statement says how many consults of the plan were used, open and closed', async () => {
        const d = await doctorWith({ model: 'SUBSCRIPTION', subscriptionFeePaise: 200_000, includedConsults: 20, extraConsultPaise: 10_000 }, ist('2026-11-01T00:00:00'));
        for (let i = 0; i < 5; i++) await consult(d.profile.id, { startsAt: ist(`2026-11-1${i}T10:00:00`), status: 'COMPLETED', cardPaise: 0, walletPaise: 50_000 });
        await st.syncDoctorLedger({ db: db() });
        const open = await st.monthStatement(d.profile.id, '2026-11', { db: db(), now: NOV_DONE });
        expect(open.usage).toEqual({ used: 5, included: 20 });
        await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        const closed = await st.myMonth(d.profile.id, '2026-11', { db: db(), now: NOV_DONE });
        // ₹2,500 earned less the ₹2,000 fee: ₹500 to pay, so the month waits for a transfer.
        expect([closed.status, closed.usage]).toEqual(['CLOSED', { used: 5, included: 20 }]);
        // Other models have no plan to count against.
        const c = await doctorWith(commission);
        expect((await st.monthStatement(c.profile.id, '2026-11', { db: db(), now: NOV_DONE })).usage).toBeNull();
    });

    it('the month overview carries what the payouts page needs: no-shows, closable, order, paid date', async () => {
        const flagged = await doctorWith(commission);
        for (let i = 1; i <= 6; i++) await consult(flagged.profile.id, { startsAt: ist(`2026-11-0${i}T10:00:00`), status: 'NO_SHOW_DOCTOR' });
        const late = await doctorWith(commission, ist('2026-10-01T09:00:00'));
        await consult(late.profile.id, { startsAt: ist('2026-10-05T10:00:00'), status: 'COMPLETED' });
        // A contract from October with nothing in it: October still has to close (empty) first.
        const idle = await doctorWith(commission, ist('2026-10-01T09:00:00'));
        await consult(idle.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        const paid = await doctorWith(commission);
        await consult(paid.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await st.closeMonth(paid.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        await st.markMonthPaid(paid.profile.id, '2026-11', { reference: 'UTR42', paidOn: '2026-12-02' }, admin.id, { db: db(), now: NOV_DONE });
        await st.syncDoctorLedger({ db: db() });

        const rowsOf = await st.monthOverview('2026-11', { db: db(), now: NOV_DONE });
        const byId = new Map(rowsOf.map((r) => [r.doctorId, r]));
        expect(byId.get(flagged.profile.id)).toMatchObject({ status: 'OPEN', removalFlag: true, penaltyCount: 6, closable: true, earlierMonthOpen: false, paidAt: null });
        // October still open for this doctor: November cannot be closed before it.
        expect(byId.get(late.profile.id)).toMatchObject({ status: 'OPEN', earlierMonthOpen: true, firstOpenMonth: '2026-10', removalFlag: false, penaltyCount: 0 });
        expect(byId.get(idle.profile.id)).toMatchObject({ earlierMonthOpen: true, firstOpenMonth: '2026-10' });
        await expect(st.closeMonth(idle.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE })).rejects.toThrow(/Close 2026-10 first/);
        expect(byId.get(paid.profile.id)).toMatchObject({ status: 'PAID', closable: false, paidReference: 'UTR42', paidAt: new Date('2026-12-01T18:30:00Z') });
    });

    it('a month before the doctor\'s first one to settle cannot be closed and is left out of the overview', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        const sep = await st.monthStatement(d.profile.id, '2026-09', { db: db(), now: NOV_DONE });
        expect([sep.closable, sep.earlierMonthOpen, sep.beforeStart, sep.firstOpenMonth]).toEqual([false, false, true, '2026-11']);
        expect((await st.monthOverview('2026-09', { db: db(), now: NOV_DONE })).map((r) => r.doctorId)).not.toContain(d.profile.id);
        const nov = await st.monthStatement(d.profile.id, '2026-11', { db: db(), now: NOV_DONE });
        expect([nov.closable, nov.beforeStart, nov.firstOpenMonth]).toEqual([true, false, null]);
    });

    it('each row says which pay model priced it, also when it lands in a month under other terms', async () => {
        const d = await doctorWith(commission);
        // Subscription from December; a November consult is synced only after November closed.
        await st.setContract(d.profile.id, { model: 'SUBSCRIPTION', subscriptionFeePaise: 0, includedConsults: 10, extraConsultPaise: 0 }, admin.id, { db: db(), now: ist('2026-11-20T10:00:00') });
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        await consult(d.profile.id, { startsAt: ist('2026-11-28T10:00:00'), status: 'COMPLETED' });
        await consult(d.profile.id, { startsAt: ist('2026-12-03T10:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });
        const dec = await st.myMonth(d.profile.id, '2026-12', { db: db(), now: ist('2026-12-10T10:00:00') });
        expect(dec.entries.map((e) => [e.model, e.amountPaise])).toEqual([['COMMISSION', 40_000], ['SUBSCRIPTION', 50_000 - 1_298]]);
        const closedNov = await st.myMonth(d.profile.id, '2026-11', { db: db(), now: ist('2026-12-10T10:00:00') });
        expect(closedNov.entries.map((e) => e.model)).toEqual(['COMMISSION']);
    });

    it('audit rows commit with the change: a failed audit leaves no adjustment, close or payment behind', async () => {
        const d = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        const boom = async () => { throw new Error('audit down'); };
        const adj = { amountPaise: 500, reason: 'Goodwill', requestId: randomUUID() };
        await expect(st.addAdjustment(d.profile.id, adj, admin.id, { db: db(), now: ist('2026-11-20T10:00:00'), audit: boom })).rejects.toThrow('audit down');
        expect(await testDb.doctorLedgerEntry.count({ where: { kind: 'ADJUSTMENT' } })).toBe(0);
        // The retry with the same request id now writes the row and its audit.
        let audited = 0;
        const ok = await st.addAdjustment(d.profile.id, adj, admin.id, { db: db(), now: ist('2026-11-20T10:00:00'), audit: async () => { audited++; } });
        expect([ok.created, audited]).toEqual([true, 1]);

        await expect(st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE, audit: boom })).rejects.toThrow('audit down');
        expect(await testDb.doctorSettlement.count({ where: { doctorId: d.profile.id } })).toBe(0);
        await st.closeMonth(d.profile.id, '2026-11', admin.id, { db: db(), now: NOV_DONE });
        await expect(st.markMonthPaid(d.profile.id, '2026-11', { reference: 'UTR5', paidOn: '2026-12-02' }, admin.id, { db: db(), now: ist('2026-12-03T10:00:00'), audit: boom })).rejects.toThrow('audit down');
        expect((await testDb.doctorSettlement.findFirstOrThrow({ where: { doctorId: d.profile.id } })).status).toBe('CLOSED');
    });

    // ── HTTP and access ─────────────────────────────────

    async function call(app: { url: string }, method: string, path: string, user: { id: string }, body?: object) {
        const u = await testDb.user.findUniqueOrThrow({ where: { id: user.id } });
        const res = await fetch(`${app.url}${path}`, {
            method,
            headers: { authorization: `Bearer ${tokenFor(u)}`, 'content-type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    }

    it('super admin over HTTP: contract, close, paid, all audited', async () => {
        const d = await doctorWith(null);
        const put = await call(adminApp, 'PUT', `/admin/consult/settlement/doctors/${d.profile.id}/contract`, admin, commission);
        expect(put.status).toBe(200);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        // The real clock is used over HTTP: November is over by the time these tests run.
        const close = await call(adminApp, 'POST', `/admin/consult/settlement/doctors/${d.profile.id}/months/2026-11/close`, admin);
        expect(close.status, JSON.stringify(close.body)).toBe(200);
        expect(close.body.payablePaise).toBe(40_000);
        const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
        const paid = await call(adminApp, 'POST', `/admin/consult/settlement/doctors/${d.profile.id}/months/2026-11/paid`, admin, { reference: 'UTR999', paidOn: today });
        expect(paid.status, JSON.stringify(paid.body)).toBe(200);
        const overview = await call(adminApp, 'GET', '/admin/consult/settlement/months/2026-11', admin);
        expect(overview.body.doctors).toEqual([expect.objectContaining({ doctorId: d.profile.id, status: 'PAID', payablePaise: 40_000, paidReference: 'UTR999' })]);
        const actions = (await testDb.adminAuditLog.findMany({ where: { targetId: d.profile.id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
        expect(actions).toEqual(['DOCTOR_CONTRACT_SET', 'DOCTOR_MONTH_CLOSE', 'DOCTOR_MONTH_PAID']);
        const bad = await call(adminApp, 'PUT', `/admin/consult/settlement/doctors/${d.profile.id}/contract`, admin, { model: 'COMMISSION', commissionBps: 20_000 });
        expect(bad.status).toBe(400);

        // A double-clicked adjustment: one ledger row, one audit row, the same answer twice.
        const adj = { amountPaise: -1_000, reason: 'Share taken back', requestId: randomUUID() };
        const [a1, a2] = await Promise.all([1, 2].map(() => call(adminApp, 'POST', `/admin/consult/settlement/doctors/${d.profile.id}/adjustments`, admin, adj)));
        expect([a1.status, a2.status]).toEqual([200, 200]);
        expect(a1.body.id).toBe(a2.body.id);
        expect(await testDb.adminAuditLog.count({ where: { targetId: d.profile.id, action: 'DOCTOR_LEDGER_ADJUSTMENT' } })).toBe(1);
        // Mark paid again with the same reference (a lost reply): no second audit row.
        const again = await call(adminApp, 'POST', `/admin/consult/settlement/doctors/${d.profile.id}/months/2026-11/paid`, admin, { reference: 'UTR999', paidOn: today });
        expect(again.status).toBe(200);
        expect(await testDb.adminAuditLog.count({ where: { targetId: d.profile.id, action: 'DOCTOR_MONTH_PAID' } })).toBe(1);
    });

    it('a doctor sees only their own month, without DocNow\'s margin; others are refused', async () => {
        const d = await doctorWith(commission);
        const other = await doctorWith(commission);
        await consult(d.profile.id, { startsAt: ist('2026-11-05T10:00:00'), status: 'COMPLETED' });
        await consult(other.profile.id, { startsAt: ist('2026-11-05T11:00:00'), status: 'COMPLETED' });
        await consult(other.profile.id, { startsAt: ist('2026-11-06T11:00:00'), status: 'COMPLETED' });
        await st.syncDoctorLedger({ db: db() });

        const mine = await call(doctorApp, 'GET', '/doctors/me/earnings?month=2026-11', d.user);
        expect(mine.status).toBe(200);
        expect(mine.body.entries).toHaveLength(1);
        expect(mine.body.totals).toMatchObject({ consultCount: 1, earningsPaise: 40_000 });
        expect(JSON.stringify(mine.body)).not.toMatch(/docnowPaise|discountPaise|createdById/);
        expect(mine.body.usage).toBeNull();

        // Doctors and patients cannot reach the admin routes; patients cannot reach a doctor's earnings.
        expect((await call(adminApp, 'GET', `/admin/consult/settlement/doctors/${other.profile.id}/months/2026-11`, d.user)).status).toBe(403);
        expect((await call(adminApp, 'POST', `/admin/consult/settlement/doctors/${d.profile.id}/adjustments`, d.user, { amountPaise: 100, reason: 'self', requestId: randomUUID() })).status).toBe(403);
        expect((await call(doctorApp, 'GET', '/doctors/me/earnings?month=2026-11', { id: booker.userId })).status).toBe(403);
        expect((await call(doctorApp, 'GET', '/doctors/me/earnings?month=nope', d.user)).status).toBe(400);
    });
});
