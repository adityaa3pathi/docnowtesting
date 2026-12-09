/**
 * Free follow-up against real Postgres: booking it free inside the 7 days, one per visit (also in a
 * race), same doctor and person only, the doctor's view, the rebook after a doctor no-show, the
 * query after a second miss and the staff reply.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { consistencyViolations, describeDb, makeConsultation, makeDoctor, makePatient, makeSlot, makeUser, resetConsultData, testDb } from './test/db';
import { FakeRazorpay } from './test/fakeRazorpay';
import { serve, tokenFor, useTestJwtSecret } from './test/http';

useTestJwtSecret();

const HOUR = 60;
const DAY = 24 * HOUR;

describeDb('free follow-up (real Postgres)', () => {
    let booking: typeof import('./consultations.booking');
    let noShow: typeof import('./consultations.noShow');
    let reschedule: typeof import('./consultations.reschedule');
    let doctorList: typeof import('./doctors.consultations');
    let app: { url: string; close: () => Promise<void> };
    let mgrApp: { url: string; close: () => Promise<void> };
    let razorpay: FakeRazorpay;

    beforeAll(async () => {
        booking = await import('./consultations.booking');
        noShow = await import('./consultations.noShow');
        reschedule = await import('./consultations.reschedule');
        doctorList = await import('./doctors.consultations');
        app = await serve('/consult', (await import('./consultations.routes')).consultPatientRoutes);
        mgrApp = await serve('/manager', (await import('./consultations.manager.routes')).consultManagerRoutes);
    });
    afterAll(async () => {
        await app?.close();
        await mgrApp?.close();
        await testDb?.$disconnect();
    });
    beforeEach(async () => {
        await resetConsultData();
        razorpay = new FakeRazorpay();
    });
    afterEach(async () => {
        expect(await consistencyViolations()).toEqual([]);
    });

    let n = 0;
    const key = () => `key-fu-${++n}-12345678`;

    /** A completed paid visit that ended `daysAgo` days ago. */
    async function visit(daysAgo = 1) {
        const doctor = await makeDoctor();
        const user = await makeUser();
        const patient = await makePatient(user.id);
        const slot = await makeSlot(doctor.profile.id, -daysAgo * DAY, 'BOOKED');
        const c = await makeConsultation({ userId: user.id, patientId: patient.id, doctorId: doctor.profile.id, slotId: slot.id, startsAt: slot.startsAt, status: 'COMPLETED' });
        await testDb.consultation.update({ where: { id: c.id }, data: { endedAt: new Date(slot.startsAt.getTime() + 15 * 60_000), doctorJoinedAt: slot.startsAt, confirmingPaymentId: 'pay_visit' } });
        return { doctor, user, patient, id: c.id };
    }
    const bookFree = (v: Awaited<ReturnType<typeof visit>>, slotId: string, extra: Partial<Parameters<typeof booking.createBooking>[0]> = {}) =>
        booking.createBooking({ userId: v.user.id, patientId: v.patient.id, slotId, idempotencyKey: key(), followUpOf: v.id, ...extra }, { razorpay });
    const errorOf = async (p: Promise<unknown>) => p.then(() => null, (e: { status: number; message: string }) => ({ status: e.status, message: e.message }));

    it('books the follow-up free inside the 7 days, once, and the doctor sees it as a follow-up', async () => {
        const v = await visit();
        const view0 = await booking.getBooking(v.user.id, v.id);
        expect(view0.freeFollowUp).toMatchObject({ state: 'AVAILABLE', kind: 'FREE', visitId: v.id, doctorId: v.doctor.profile.id });

        const slot = await makeSlot(v.doctor.profile.id, 2 * DAY);
        const res = await bookFree(v, slot.id);
        expect(res).toMatchObject({ status: 'CONFIRMED', amountPaise: 0, feePaise: 0, razorpayOrderId: null });
        expect(razorpay.orders).toHaveLength(0);
        const row = await testDb.consultation.findUniqueOrThrow({ where: { id: res.consultationId } });
        expect(row).toMatchObject({ followUpOfId: v.id, feePaise: 0, platformFeePaise: 0, confirmingPaymentId: `free:${row.id}` });
        expect(row.followUpUntil).not.toBeNull();

        const fuView = await booking.getBooking(v.user.id, res.consultationId);
        expect(fuView).toMatchObject({ isFollowUp: true, followUpOfId: v.id, freeFollowUp: { state: 'BOOKED', booked: { consultationId: res.consultationId } } });

        const list = await doctorList.listDoctorConsultations(v.doctor.profile.id, { scope: 'upcoming', limit: 30 });
        expect(list.items.find((i) => i.id === res.consultationId)).toMatchObject({ isFollowUp: true });

        const again = await makeSlot(v.doctor.profile.id, 3 * DAY);
        expect(await errorOf(bookFree(v, again.id))).toMatchObject({ status: 409, message: 'Your free follow-up is already booked' });
        expect(await testDb.slot.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'AVAILABLE' });
    });

    it('two tabs racing for the one free visit: exactly one wins', async () => {
        const v = await visit();
        const a = await makeSlot(v.doctor.profile.id, 2 * DAY);
        const b = await makeSlot(v.doctor.profile.id, 3 * DAY);
        const results = await Promise.allSettled([bookFree(v, a.id), bookFree(v, b.id)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await testDb.consultation.count({ where: { followUpOfId: v.id } })).toBe(1);
    });

    it('refuses a slot past the window, another doctor, another person, someone else, and wallet or promo', async () => {
        const v = await visit(1);
        const late = await makeSlot(v.doctor.profile.id, 8 * DAY);
        expect(await errorOf(bookFree(v, late.id))).toMatchObject({ status: 400 });

        const other = await makeDoctor();
        const otherSlot = await makeSlot(other.profile.id, 2 * DAY);
        expect(await errorOf(bookFree(v, otherSlot.id))).toMatchObject({ status: 400, message: 'A free follow-up is with the same doctor' });

        const slot = await makeSlot(v.doctor.profile.id, 2 * DAY);
        const sibling = await testDb.patient.create({ data: { userId: v.user.id, name: 'Sibling', relation: 'SIBLING', age: 20, gender: 'M' } });
        expect(await errorOf(bookFree(v, slot.id, { patientId: sibling.id }))).toMatchObject({ status: 400, message: 'A free follow-up is for the same person as the visit' });

        const stranger = await makeUser();
        const strangerPatient = await makePatient(stranger.id);
        expect(await errorOf(bookFree(v, slot.id, { userId: stranger.id, patientId: strangerPatient.id }))).toMatchObject({ status: 404 });

        expect(await errorOf(bookFree(v, slot.id, { useWallet: true }))).toMatchObject({ status: 400 });
        expect(await errorOf(bookFree(v, slot.id, { promoCode: 'FLAT100' }))).toMatchObject({ status: 400 });
        expect(await testDb.consultation.count({ where: { followUpOfId: v.id } })).toBe(0);
    });

    it('a visit that ended 8 days ago has no free follow-up left', async () => {
        const v = await visit(9);
        expect((await booking.getBooking(v.user.id, v.id)).freeFollowUp).toMatchObject({ state: 'EXPIRED' });
        const slot = await makeSlot(v.doctor.profile.id, 2 * DAY);
        expect(await errorOf(bookFree(v, slot.id))).toMatchObject({ status: 409, message: 'The free follow-up for this visit has ended' });
    });

    it('a change of time stays inside the free window', async () => {
        const v = await visit(1);
        const slot = await makeSlot(v.doctor.profile.id, 2 * DAY);
        const res = await bookFree(v, slot.id);
        const past = await makeSlot(v.doctor.profile.id, 10 * DAY);
        expect(await errorOf(reschedule.selfRescheduleBooking(v.user.id, res.consultationId, past.id))).toMatchObject({ status: 400 });
        const inside = await makeSlot(v.doctor.profile.id, 3 * DAY);
        await reschedule.selfRescheduleBooking(v.user.id, res.consultationId, inside.id);
        expect(await testDb.consultation.findUniqueOrThrow({ where: { id: res.consultationId } })).toMatchObject({ slotId: inside.id });
    });

    it('doctor misses the follow-up → one free rebook within 30 days; misses again → query, staff reply and resolve', async () => {
        const v = await visit(1);
        const first = await makeSlot(v.doctor.profile.id, 2 * DAY);
        const fu1 = await bookFree(v, first.id);
        // The no-show job runs an hour after the start: the doctor never came.
        await noShow.settleNoShows({ db: testDb, razorpay, now: new Date(first.startsAt.getTime() + HOUR * 60_000) });
        expect(await testDb.consultation.findUniqueOrThrow({ where: { id: fu1.consultationId } })).toMatchObject({ status: 'NO_SHOW_DOCTOR' });
        expect(await testDb.consultationRefund.count()).toBe(0);

        const missedView = await booking.getBooking(v.user.id, fu1.consultationId);
        expect(missedView.freeFollowUp).toMatchObject({ state: 'AVAILABLE', kind: 'REBOOK', visitId: v.id });

        // Past the first 7 days, inside the 30 after the miss.
        const rebookSlot = await makeSlot(v.doctor.profile.id, 20 * DAY);
        const fu2 = await bookFree(v, rebookSlot.id);
        expect(fu2).toMatchObject({ status: 'CONFIRMED', amountPaise: 0 });

        // Too early for a query.
        const post = (id: string, message: string) => fetch(`${app.url}/consult/bookings/${id}/follow-up-query`, {
            method: 'POST', headers: { authorization: `Bearer ${tokenFor(v.user)}`, 'content-type': 'application/json' }, body: JSON.stringify({ message }),
        });
        expect((await post(v.id, 'The doctor did not come')).status).toBe(409);

        await noShow.settleNoShows({ db: testDb, razorpay, now: new Date(rebookSlot.startsAt.getTime() + HOUR * 60_000) });
        expect((await booking.getBooking(v.user.id, v.id)).freeFollowUp).toMatchObject({ state: 'QUERY', reason: 'MISSED_TWICE', canRaiseQuery: true, query: null });
        const third = await makeSlot(v.doctor.profile.id, 21 * DAY);
        expect(await errorOf(bookFree(v, third.id))).toMatchObject({ status: 409 });

        expect((await post(fu2.consultationId, 'short')).status).toBe(400);
        const raised = await post(fu2.consultationId, 'The doctor missed both of my follow-ups.');
        expect(raised.status).toBe(201);
        expect((await raised.json()).freeFollowUp).toMatchObject({ state: 'QUERY', canRaiseQuery: false, query: { status: 'OPEN', message: 'The doctor missed both of my follow-ups.' } });
        // Once per visit: a repeat changes nothing.
        expect((await post(v.id, 'Another message about it')).status).toBe(201);
        expect(await testDb.consultQuery.count()).toBe(1);

        // Staff: patients cannot reach the queue; a manager lists, replies and resolves.
        const list = (u: { id: string; tokenVersion: number }) => fetch(`${mgrApp.url}/manager/follow-up-queries`, { headers: { authorization: `Bearer ${tokenFor(u)}` } });
        expect((await list(v.user)).status).toBe(403);
        const manager = await testDb.user.create({ data: { mobile: `6${String(Date.now()).slice(-9)}`, name: 'Manager', role: 'MANAGER' } });
        const open = await (await list(manager)).json();
        expect(open.openCount).toBe(1);
        expect(open.items[0]).toMatchObject({ status: 'OPEN', doctor: { id: v.doctor.profile.id }, visit: { consultationId: v.id } });
        expect(open.items[0].followUps.filter((f: { doctorMissed: boolean }) => f.doctorMissed)).toHaveLength(2);

        const reply = await fetch(`${mgrApp.url}/manager/follow-up-queries/${open.items[0].id}/reply`, {
            method: 'POST', headers: { authorization: `Bearer ${tokenFor(manager)}`, 'content-type': 'application/json' },
            body: JSON.stringify({ reply: 'Sorry. We have refunded ₹500 to your wallet.', resolve: true }),
        });
        expect(reply.status).toBe(200);
        expect(await reply.json()).toMatchObject({ status: 'RESOLVED', reply: 'Sorry. We have refunded ₹500 to your wallet.' });
        expect((await booking.getBooking(v.user.id, v.id)).freeFollowUp).toMatchObject({ query: { status: 'RESOLVED', reply: 'Sorry. We have refunded ₹500 to your wallet.' } });
    });

    it('the rebook window runs out 30 days after the miss: query instead', async () => {
        const v = await visit(1);
        const first = await makeSlot(v.doctor.profile.id, 2 * DAY);
        const fu1 = await bookFree(v, first.id);
        await noShow.settleNoShows({ db: testDb, razorpay, now: new Date(first.startsAt.getTime() + HOUR * 60_000) });
        const { freeFollowUpView } = await import('./consultations.freeFollowUp');
        const later = new Date(first.startsAt.getTime() + 32 * DAY * 60_000);
        expect(await freeFollowUpView({ id: fu1.consultationId, status: 'NO_SHOW_DOCTOR', followUpOfId: v.id }, testDb, later)).toMatchObject({ state: 'QUERY', reason: 'REBOOK_EXPIRED' });
    });
});
