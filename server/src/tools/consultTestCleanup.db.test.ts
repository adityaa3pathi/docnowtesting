import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeDb, makeConsultation, makeDoctor, makePatient, makeSlot, makeUser, resetConsultData, testDb } from '../modules/consultations/test/db';
import { monthStart } from '../modules/consultations/consultations.settlement';
import { parseArgs, report } from './cleanupTestConsults';

const DAY = 86_400_000;
const thisMonth = () => monthStart(new Date());

describe('command line', () => {
    it('reads phones, switches and the confirm count', () => {
        expect(parseArgs(['--phones', '9876543210, +91 91234 56789', '--consult-testers', '--apply', '--confirm', '3'])).toEqual({
            mobiles: ['9876543210', '+91 91234 56789'], consultTesters: true, allowRealBookers: false, allowOpenOrders: false, apply: true, confirm: 3, json: false,
        });
        expect(parseArgs([]).apply).toBe(false);
    });

    it('a blocked plan says so and gives no apply command', () => {
        const text = report({ testAccounts: [], unknownMobiles: ['6000000000'], consultations: [], counts: { consultations: 0 }, ledger: [], cardPayments: [], openOrders: [], walletPaise: 0, realWallet: [], keptClosedMonth: [], files: [], freedSlots: 0, blockers: ['No test accounts given'] });
        expect(text).toContain('No account for: 6000000000');
        expect(text).toContain('BLOCKED');
        expect(text).not.toContain('--apply');
    });
});

describeDb('test consultation cleanup (real Postgres)', () => {
    let cleanup: typeof import('./consultTestCleanup');
    beforeAll(async () => { cleanup = await import('./consultTestCleanup'); });
    afterAll(async () => { await testDb?.$disconnect(); });
    beforeEach(async () => {
        await resetConsultData();
        await testDb.$executeRawUnsafe('TRUNCATE "HealthRecordAccess", "PromoRedemption"');
        await testDb.featureFlagTester.deleteMany({});
    });

    /** A finished consultation with a captured card payment, part refunded, and its ledger earning. */
    async function finished(bookerId: string, doctor: { profile: { id: string } }, opts: { status?: 'COMPLETED' | 'CONFIRMED'; daysAgo?: number } = {}) {
        const patient = await makePatient(bookerId);
        const slot = await makeSlot(doctor.profile.id, -(opts.daysAgo ?? 2) * 24 * 60, 'BOOKED');
        const c = await makeConsultation({ userId: bookerId, patientId: patient.id, doctorId: doctor.profile.id, slotId: slot.id, startsAt: slot.startsAt, status: opts.status ?? 'COMPLETED' });
        const pay = await testDb.consultationPayment.create({
            data: { consultationId: c.id, source: 'RAZORPAY', razorpayOrderId: `order_${randomUUID().slice(0, 8)}`, razorpayPaymentId: `pay_${randomUUID().slice(0, 8)}`, amountPaise: 50000, status: 'CAPTURED', capturedAt: new Date() },
        });
        await testDb.consultationRefund.create({ data: { consultationId: c.id, paymentId: pay.id, reason: 'ADMIN', amountPaise: 10000, status: 'PROCESSED', receipt: `rf_${randomUUID().slice(0, 8)}` } });
        await testDb.prescription.create({ data: { consultationId: c.id, medicines: [], recommendedTests: [], doctorSnapshot: {}, patientSnapshot: {} } });
        await testDb.consultationMessage.create({ data: { consultationId: c.id, senderRole: 'DOCTOR', senderIdentity: `doctor:${doctor.profile.id}`, body: 'Hello', clientId: randomUUID() } });
        await testDb.healthRecordAccess.create({ data: { consultationId: c.id, doctorId: doctor.profile.id, patientId: patient.id, action: 'RECORD' } });
        await testDb.doctorLedgerEntry.create({
            data: { key: `earning:${c.id}`, doctorId: doctor.profile.id, kind: 'CONSULT_EARNING', periodStart: thisMonth(), eventAt: new Date(), amountPaise: 40000, consultationId: c.id },
        });
        return { c, slot, patient };
    }

    async function world() {
        const tester = await makeUser();
        const real = await makeUser();
        const realDoctor = await makeDoctor();
        const testDoctor = await makeDoctor();
        const promo = await testDb.promoCode.create({ data: { code: `TEST${randomUUID().slice(0, 6)}`, discountType: 'FLAT', discountValue: 100, redeemedCount: 1, appliesTo: 'CONSULT' } });
        const testBooking = await finished(tester.id, realDoctor);
        await testDb.promoRedemption.create({ data: { userId: tester.id, promoCodeId: promo.id, consultationId: testBooking.c.id } });
        await testDb.doctorReview.create({ data: { consultationId: testBooking.c.id, doctorId: realDoctor.profile.id, authorUserId: tester.id, rating: 5 } });
        const realBooking = await finished(real.id, realDoctor);
        return { tester, real, realDoctor, testDoctor, promo, testBooking, realBooking };
    }

    it('dry run: lists only the test booking, its ledger row and the Razorpay money, and changes nothing', async () => {
        const w = await world();
        const plan = await cleanup.planCleanup(testDb, { mobiles: [`+91 ${w.tester.mobile}`] });
        expect(plan.blockers).toEqual([]);
        expect(plan.consultations.map((c) => c.id)).toEqual([w.testBooking.c.id]);
        expect(plan.counts).toMatchObject({ consultations: 1, payments: 1, refunds: 1, prescriptions: 1, chatMessages: 1, reviews: 1, promoRedemptions: 1, ledgerRows: 1 });
        expect(plan.ledger).toEqual([expect.objectContaining({ doctorId: w.realDoctor.profile.id, rows: 1, amountPaise: 40000 })]);
        expect(plan.cardPayments).toEqual([expect.objectContaining({ consultationId: w.testBooking.c.id, amountPaise: 50000, refundedPaise: 10000, netPaise: 40000 })]);
        expect(await testDb.consultation.count()).toBe(2);
        expect(await testDb.doctorLedgerEntry.count()).toBe(2);
    });

    it('apply: removes the test booking and everything under it; the real booking and its ledger row stay', async () => {
        const w = await world();
        await expect(cleanup.applyCleanup(testDb, { mobiles: [w.tester.mobile], confirm: 2 })).rejects.toThrow('Expected 2 consultations, found 1');
        expect(await testDb.consultation.count()).toBe(2);

        const done = await cleanup.applyCleanup(testDb, { mobiles: [w.tester.mobile], confirm: 1 });
        expect(done.removed).toBe(1);
        expect(await testDb.consultation.findMany({ select: { id: true } })).toEqual([{ id: w.realBooking.c.id }]);
        expect(await testDb.doctorLedgerEntry.findMany({ select: { consultationId: true } })).toEqual([{ consultationId: w.realBooking.c.id }]);
        for (const n of [
            testDb.consultationPayment.count({ where: { consultationId: w.testBooking.c.id } }),
            testDb.consultationRefund.count({ where: { consultationId: w.testBooking.c.id } }),
            testDb.prescription.count({ where: { consultationId: w.testBooking.c.id } }),
            testDb.consultationMessage.count({ where: { consultationId: w.testBooking.c.id } }),
            testDb.doctorReview.count({ where: { consultationId: w.testBooking.c.id } }),
        ]) expect(await n).toBe(0);
        // The record-access audit trail is kept.
        expect(await testDb.healthRecordAccess.count({ where: { consultationId: w.testBooking.c.id } })).toBe(1);
        expect((await testDb.promoCode.findUniqueOrThrow({ where: { id: w.promo.id } })).redeemedCount).toBe(0);
        // The real booking keeps its payment, prescription and messages.
        expect(await testDb.consultationPayment.count({ where: { consultationId: w.realBooking.c.id } })).toBe(1);
        // The append-only trigger is back on after the transaction.
        await expect(testDb.doctorLedgerEntry.deleteMany({})).rejects.toThrow(/append-only/);
    });

    it('a test doctor\'s bookings count too, and testers can come from the consult flag list', async () => {
        const w = await world();
        const tb = await finished(w.tester.id, w.testDoctor);
        await testDb.featureFlagTester.createMany({ data: [{ flagKey: 'consult', userId: w.tester.id }, { flagKey: 'consult', userId: w.testDoctor.user.id }] });
        const plan = await cleanup.planCleanup(testDb, { consultTesters: true });
        expect(plan.consultations.map((c) => c.id).sort()).toEqual([w.testBooking.c.id, tb.c.id].sort());
        expect(plan.consultations.find((c) => c.id === tb.c.id)).toMatchObject({ bookerIsTest: true, doctorIsTest: true });
    });

    it('refuses: a real patient booked the test doctor (unless allowed)', async () => {
        const w = await world();
        const rb = await finished(w.real.id, w.testDoctor);
        const plan = await cleanup.planCleanup(testDb, { mobiles: [w.testDoctor.user.mobile] });
        expect(plan.blockers.join()).toContain(`Booked by a real account ${w.real.mobile}`);
        await expect(cleanup.applyCleanup(testDb, { mobiles: [w.testDoctor.user.mobile], confirm: 1 })).rejects.toThrow(/Cleanup blocked/);
        const allowed = await cleanup.planCleanup(testDb, { mobiles: [w.testDoctor.user.mobile], allowRealBookers: true });
        expect(allowed.blockers).toEqual([]);
        expect(allowed.consultations.map((c) => c.id)).toEqual([rb.c.id]);
        // Its card payment is marked as a real booker's, and wallet money is listed for a refund.
        expect(allowed.cardPayments).toEqual([expect.objectContaining({ consultationId: rb.c.id, bookerIsTest: false })]);
        await testDb.consultationPayment.create({ data: { consultationId: rb.c.id, source: 'WALLET', amountPaise: 30000, status: 'CAPTURED' } });
        const withWallet = await cleanup.planCleanup(testDb, { mobiles: [w.testDoctor.user.mobile], allowRealBookers: true });
        expect(withWallet.walletPaise).toBe(0);
        expect(withWallet.realWallet).toEqual([{ consultationId: rb.c.id, bookerMobile: w.real.mobile, amountPaise: 30000 }]);
    });

    it('refuses: a booking not finished, a refund in progress, or a fresh unpaid Razorpay order', async () => {
        const w = await world();
        const live = await finished(w.tester.id, w.testDoctor, { status: 'CONFIRMED' });
        let plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile] });
        expect(plan.blockers.join()).toContain(`Not finished: ${live.c.id}`);
        await testDb.consultation.update({ where: { id: live.c.id }, data: { status: 'CANCELLED' } });

        await testDb.consultationRefund.updateMany({ where: { consultationId: live.c.id }, data: { status: 'PENDING' } });
        plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile] });
        expect(plan.blockers.join()).toContain(`Refund still in progress: ${live.c.id}`);
        await testDb.consultationRefund.updateMany({ where: { consultationId: live.c.id }, data: { status: 'PROCESSED' } });

        await testDb.consultation.update({ where: { id: live.c.id }, data: { status: 'EXPIRED' } });
        await testDb.consultationPayment.create({ data: { consultationId: live.c.id, source: 'RAZORPAY', razorpayOrderId: 'order_open', amountPaise: 50000 } });
        plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile] });
        expect(plan.blockers.join()).toContain('Razorpay order order_open could still be paid');
        // Older: still blocked, unless allowed; then listed to watch for.
        const later = new Date(Date.now() + 3 * DAY);
        plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile], now: later });
        expect(plan.blockers).toEqual([expect.stringContaining('Unpaid Razorpay order order_open')]);
        expect(plan.blockers[0]).toContain('--allow-open-orders');
        plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile], now: later, allowOpenOrders: true });
        expect(plan.blockers).toEqual([]);
        expect(plan.openOrders).toEqual([{ consultationId: live.c.id, razorpayOrderId: 'order_open', amountPaise: 50000 }]);
    });

    it('leaves a booking whose ledger month is already closed in place, lists it, and still cleans the rest', async () => {
        const w = await world();
        const other = await finished(w.tester.id, w.testDoctor);
        await testDb.doctorSettlement.create({
            data: {
                doctorId: w.realDoctor.profile.id, periodStart: thisMonth(), periodEnd: new Date(thisMonth().getTime() + 31 * DAY), contractSnapshot: {},
                consultCount: 2, earningsPaise: 80000, penaltiesPaise: 0, payrollPaise: 0, subscriptionPaise: 0, adjustmentsPaise: 0, carryInPaise: 0, totalPaise: 80000, payablePaise: 80000, carryOutPaise: 0,
            },
        });
        const plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile] });
        expect(plan.blockers).toEqual([]);
        expect(plan.keptClosedMonth).toEqual([{ consultationId: w.testBooking.c.id, doctor: w.realDoctor.profile.displayName, month: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7) }]);
        expect(plan.consultations.map((c) => c.id)).toEqual([other.c.id]);
        await cleanup.applyCleanup(testDb, { mobiles: [w.tester.mobile], confirm: 1 });
        expect((await testDb.consultation.findMany({ select: { id: true } })).map((c) => c.id).sort()).toEqual([w.testBooking.c.id, w.realBooking.c.id].sort());
        expect(await testDb.doctorLedgerEntry.count({ where: { consultationId: w.testBooking.c.id } })).toBe(1);
    });

    it('nothing given, or a number with no account: blocked, with the number named', async () => {
        const plan = await cleanup.planCleanup(testDb, { mobiles: ['6000000000', 'abc'] });
        expect(plan.unknownMobiles).toEqual(['6000000000']);
        expect(plan.blockers).toEqual(expect.arrayContaining(['Not a mobile number: "abc"', 'No account for 6000000000: check the numbers', expect.stringContaining('No test accounts given')]));
    });

    it('a mistyped number blocks the run even when other numbers are fine', async () => {
        const w = await world();
        const plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile, '6000000000'] });
        expect(plan.blockers).toEqual(['No account for 6000000000: check the numbers']);
        await expect(cleanup.applyCleanup(testDb, { mobiles: [w.tester.mobile, '6000000000'], confirm: 1 })).rejects.toThrow(/Cleanup blocked/);
    });

    it('puts a future slot a removed test booking held back on sale', async () => {
        const w = await world();
        const patient = await makePatient(w.tester.id);
        const slot = await makeSlot(w.testDoctor.profile.id, 3 * 24 * 60, 'BOOKED');
        await makeConsultation({ userId: w.tester.id, patientId: patient.id, doctorId: w.testDoctor.profile.id, slotId: slot.id, startsAt: slot.startsAt, status: 'CANCELLED' });
        const plan = await cleanup.planCleanup(testDb, { mobiles: [w.tester.mobile] });
        expect(plan.freedSlots).toBe(1);
        await cleanup.applyCleanup(testDb, { mobiles: [w.tester.mobile], confirm: plan.consultations.length });
        expect((await testDb.slot.findUniqueOrThrow({ where: { id: slot.id } })).status).toBe('AVAILABLE');
    });
});
