/**
 * P12 S2 against real Postgres: the opt-in per prescription, the reminder settings, and the
 * minute job sending each dose and refill reminder once, to the right person, only while allowed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { consistencyViolations, describeDb, makeConsultation, makeDoctor, makePatient, makeSlot, makeUser, resetConsultData, testDb } from './test/db';
import { serve, tokenFor, useTestJwtSecret } from './test/http';
import type { ExpoMessage, ExpoTicket } from '../../services/expoPush';

useTestJwtSecret();

/** An IST wall-clock time as an instant. */
const ist = (s: string) => new Date(`${s}+05:30`);
const ISSUED = ist('2026-12-05T10:00:00');
/** Paracetamol morning and night for 7 days from the night of 5 Dec (last dose the morning of the 12th; refill on the 10th). */
const PARA = { name: 'Paracetamol', strength: '650 mg', dose: '1 tablet', frequency: '', doseTimes: ['MORNING', 'NIGHT'], foodTiming: 'AFTER_FOOD', durationDays: 7, duration: '', instructions: '' };
const CETI = { name: 'Cetirizine', strength: '10 mg', dose: '1 tablet', frequency: '', doseTimes: ['NIGHT'], foodTiming: null, durationDays: 3, duration: '', instructions: '' };

describeDb('medicine reminders (real Postgres)', () => {
    let reminders: typeof import('./consultations.medicineReminders');
    let rx: typeof import('./consultations.prescription');
    let patientApp: { url: string; close: () => Promise<void> };

    beforeAll(async () => {
        reminders = await import('./consultations.medicineReminders');
        rx = await import('./consultations.prescription');
        patientApp = await serve('/consult', (await import('./consultations.routes')).consultPatientRoutes);
    });
    afterAll(async () => {
        await patientApp?.close();
        await testDb?.$disconnect();
    });
    beforeEach(async () => {
        await resetConsultData();
    });
    afterEach(async () => {
        expect(await consistencyViolations()).toEqual([]);
    });

    async function call(method: string, path: string, user: { id: string }, body?: unknown) {
        const u = await testDb.user.findUniqueOrThrow({ where: { id: user.id } });
        const res = await fetch(`${patientApp.url}${path}`, {
            method,
            headers: { authorization: `Bearer ${tokenFor(u)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    }

    /** A completed visit with a prescription issued at `issuedAt`. */
    async function prescribed(medicines: unknown[] | null = [PARA, CETI], issuedAt = ISSUED) {
        const doctor = await makeDoctor();
        const user = await makeUser();
        const patient = await makePatient(user.id);
        const slot = await makeSlot(doctor.profile.id, -120, 'BOOKED');
        const c = await makeConsultation({ userId: user.id, patientId: patient.id, doctorId: doctor.profile.id, slotId: slot.id, startsAt: slot.startsAt, status: 'COMPLETED' });
        await testDb.consultation.update({ where: { id: c.id }, data: { endedAt: new Date(Date.now() - 3_600_000) } });
        if (medicines) await testDb.prescription.create({
            data: { consultationId: c.id, medicines: medicines as any, recommendedTests: [], doctorSnapshot: {}, patientSnapshot: {}, issuedAt },
        });
        return { c, doctor, user, patient };
    }

    describe('the opt-in and the settings', () => {
        it('shows the schedule, opts in and out, and hides it from anyone else', async () => {
            const v = await prescribed([PARA, CETI, { name: 'ORS', frequency: 'When needed' }], new Date());
            const path = `/consult/bookings/${v.c.id}/medicine-reminders`;
            const view = await call('GET', path, v.user);
            expect(view.status).toBe(200);
            expect(view.body).toMatchObject({ enabled: false, medicineRemindersOn: true, ended: false, times: { MORNING: '08:00', AFTERNOON: '14:00', NIGHT: '21:00' } });
            expect(view.body.medicines.map((m: any) => [m.title, m.course ? m.course.days : null])).toEqual([['Paracetamol 650 mg', 7], ['Cetirizine 10 mg', 3], ['ORS', null]]);

            expect((await call('PUT', path, v.user, { enabled: true })).body.enabled).toBe(true);
            const plan = await testDb.medicineReminderPlan.findUniqueOrThrow({ where: { consultationId_userId: { consultationId: v.c.id, userId: v.user.id } } });
            expect(plan.endsOn.toISOString().slice(0, 10)).toBe(view.body.endsOn);
            expect((await call('PUT', path, v.user, { enabled: false })).body.enabled).toBe(false);
            expect(await testDb.medicineReminderPlan.count()).toBe(1);

            const stranger = await makeUser();
            expect((await call('GET', path, stranger)).status).toBe(404);
            expect((await call('PUT', path, stranger, { enabled: true })).status).toBe(404);
            expect((await call('PUT', path, v.user, { enabled: 'yes' })).status).toBe(400);
        });

        it('refuses to turn on reminders with nothing to remind or a finished course', async () => {
            const none = await prescribed([{ name: 'ORS', frequency: 'When needed' }], new Date());
            expect((await call('PUT', `/consult/bookings/${none.c.id}/medicine-reminders`, none.user, { enabled: true })).status).toBe(409);
            const old = await prescribed([CETI], new Date(Date.now() - 10 * 86_400_000));
            const res = await call('PUT', `/consult/bookings/${old.c.id}/medicine-reminders`, old.user, { enabled: true });
            expect(res).toMatchObject({ status: 409, body: { error: 'This course of medicines has ended' } });
            // Turning off always works.
            expect((await call('PUT', `/consult/bookings/${old.c.id}/medicine-reminders`, old.user, { enabled: false })).status).toBe(200);
        });

        it('404s a booking without a prescription', async () => {
            const v = await prescribed(null);
            expect((await call('GET', `/consult/bookings/${v.c.id}/medicine-reminders`, v.user)).status).toBe(404);
        });

        it('saves the times inside their bands and the master switch', async () => {
            const u = await makeUser();
            expect((await call('GET', '/consult/notification-preferences', u)).body).toMatchObject({ medicineRemindersOn: true, times: { NIGHT: '21:00' } });
            const saved = await call('PUT', '/consult/notification-preferences', u, { times: { NIGHT: '22:30', MORNING: '07:00' } });
            expect(saved.body).toMatchObject({ medicineRemindersOn: true, times: { MORNING: '07:00', AFTERNOON: '14:00', NIGHT: '22:30' } });
            expect(await call('PUT', '/consult/notification-preferences', u, { times: { NIGHT: '23:00' } })).toMatchObject({
                status: 400, body: { error: 'The night time must be between 18:00 and 22:30' },
            });
            expect((await call('PUT', '/consult/notification-preferences', u, { quiet: true })).status).toBe(400);
            expect((await call('PUT', '/consult/notification-preferences', u, { medicineRemindersOn: false })).body).toMatchObject({ medicineRemindersOn: false, times: { NIGHT: '22:30' } });
        });
    });

    describe('the reminder job', () => {
        let whatsapp: { mobile: string; template: string; components: any[] }[];
        let pushes: ExpoMessage[];
        beforeEach(() => {
            whatsapp = [];
            pushes = [];
        });
        const send = async (mobile: string, template: string, _lang: string, components: any[]) => {
            whatsapp.push({ mobile, template, components });
            return { id: `wa_${whatsapp.length}` };
        };
        const pushSend = async (messages: ExpoMessage[]): Promise<ExpoTicket[]> => {
            pushes.push(...messages);
            return messages.map((_, i) => ({ status: 'ok', id: `tk_${pushes.length}_${i}` }));
        };
        const run = (now: Date, pageSize?: number) => reminders.sendDueMedicineReminders({ send, pushSend, now, template: 'refill_tpl', pageSize });

        async function optedIn(medicines?: unknown[]) {
            const v = await prescribed(medicines);
            await testDb.pushToken.create({ data: { userId: v.user.id, token: `ExponentPushToken[${v.c.id.slice(0, 12)}]`, platform: 'android' } });
            await reminders.setMedicineReminders(v.user.id, v.c.id, true, testDb, ISSUED);
            return v;
        }

        it('sends each dose once at its time, grouping the medicines due then', async () => {
            const v = await optedIn();
            expect(await run(ist('2026-12-05T20:59:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-05T21:00:00'))).toEqual({ sent: 1, failed: 0 });
            expect(pushes[0]).toMatchObject({ title: 'Time for your night medicines', data: { url: `docnow://consult/medicines/${v.c.id}` } });
            // A restart re-runs the minute: nothing goes twice.
            expect(await run(ist('2026-12-05T21:01:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-06T08:00:00'))).toEqual({ sent: 1, failed: 0 });
            expect(pushes[1]!.title).toBe('Time for your morning medicine');
            // No afternoon dose; no dose WhatsApp.
            expect(await run(ist('2026-12-06T14:00:00'))).toEqual({ sent: 0, failed: 0 });
            expect(whatsapp).toEqual([]);
        });

        it('follows the person\'s times, and stops for the master switch and the opt-out', async () => {
            const v = await optedIn();
            await reminders.savePreferences(v.user.id, { times: { NIGHT: '22:00' } }, testDb);
            expect(await run(ist('2026-12-05T21:00:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-05T22:05:00'))).toEqual({ sent: 1, failed: 0 });

            await reminders.savePreferences(v.user.id, { medicineRemindersOn: false }, testDb);
            expect(await run(ist('2026-12-06T08:00:00'))).toEqual({ sent: 0, failed: 0 });
            await reminders.savePreferences(v.user.id, { medicineRemindersOn: true }, testDb);
            await reminders.setMedicineReminders(v.user.id, v.c.id, false, testDb, ISSUED);
            expect(await run(ist('2026-12-06T08:00:00'))).toEqual({ sent: 0, failed: 0 });
        });

        it('sends the refill reminder by push and WhatsApp two days before the last dose', async () => {
            const v = await optedIn();
            expect(await run(ist('2026-12-10T09:30:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-10T10:00:00'))).toEqual({ sent: 2, failed: 0 });
            expect(pushes[0]).toMatchObject({ title: 'Your medicines run out soon', body: expect.stringContaining('ends on Sat, 12 Dec') });
            expect(whatsapp).toHaveLength(1);
            expect(whatsapp[0]).toMatchObject({ mobile: v.user.mobile, template: 'refill_tpl' });
            expect(await run(ist('2026-12-10T11:00:00'))).toEqual({ sent: 0, failed: 0 });
            // After the last dose, nothing more.
            expect(await run(ist('2026-12-12T21:00:00'))).toEqual({ sent: 0, failed: 0 });
        });

        it('reaches a family member who accepted the booking, and stops when their link is declined', async () => {
            const v = await prescribed();
            const family = await makeUser();
            await testDb.patient.update({ where: { id: v.patient.id }, data: { relation: 'Father', name: 'Ravi Rao', phone: family.mobile, linkedUserId: family.id } });
            await testDb.pushToken.create({ data: { userId: family.id, token: 'ExponentPushToken[family]', platform: 'android' } });
            await reminders.setMedicineReminders(family.id, v.c.id, true, testDb, ISSUED);
            expect(await run(ist('2026-12-05T21:00:00'))).toEqual({ sent: 1, failed: 0 });
            expect(pushes[0]).toMatchObject({ to: 'ExponentPushToken[family]', title: 'Time for your night medicines' });
            expect(await testDb.consultationNotification.findFirst({ where: { consultationId: v.c.id }, select: { recipient: true } })).toEqual({ recipient: 'family' });

            await testDb.patient.update({ where: { id: v.patient.id }, data: { linkDeclinedAt: new Date() } });
            expect(await run(ist('2026-12-06T08:00:00'))).toEqual({ sent: 0, failed: 0 });
        });

        it('keeps the course on the first version\'s clock when the doctor corrects it, and moves the plan\'s last day', async () => {
            const v = await optedIn([CETI]);
            const endsOn = async () => (await testDb.medicineReminderPlan.findFirstOrThrow({ where: { consultationId: v.c.id } })).endsOn.toISOString().slice(0, 10);
            expect(await endsOn()).toBe('2026-12-07');
            // A typo fix days later must not restart the course.
            await rx.reissuePrescription(v.doctor.profile.id, v.c.id, { reason: 'typo in the name', prescription: { medicines: [{ ...CETI, name: 'Cetirizine HCl' }] as any, testCodes: [] } });
            expect(await endsOn()).toBe('2026-12-07');
            // A longer course moves the last day in the same commit.
            await rx.reissuePrescription(v.doctor.profile.id, v.c.id, { reason: 'longer course', prescription: { medicines: [{ ...CETI, durationDays: 10 }] as any, testCodes: [] } });
            expect(await endsOn()).toBe('2026-12-14');
            expect(await run(ist('2026-12-13T21:00:00'))).toEqual({ sent: 1, failed: 0 });
            const view = await reminders.getMedicineReminders(v.user.id, v.c.id, testDb, ISSUED);
            expect(view.medicines[0]).toMatchObject({ title: 'Cetirizine 10 mg', course: { first: { day: '2026-12-05', slot: 'NIGHT' }, last: { day: '2026-12-14', slot: 'NIGHT' } } });
        });

        it('keeps two people on one consultation apart in the send-once record', async () => {
            const v = await optedIn();
            const family = await makeUser();
            await testDb.patient.update({ where: { id: v.patient.id }, data: { relation: 'Father', name: 'Ravi Rao', phone: family.mobile, linkedUserId: family.id } });
            await testDb.pushToken.create({ data: { userId: family.id, token: 'ExponentPushToken[family2]', platform: 'android' } });
            await reminders.setMedicineReminders(family.id, v.c.id, true, testDb, ISSUED);
            expect(await run(ist('2026-12-05T21:00:00'))).toEqual({ sent: 2, failed: 0 });
            expect(pushes.map((m) => m.title).sort()).toEqual(["Time for Ravi's night medicines", 'Time for your night medicines']);
        });

        it('pages through every live plan', async () => {
            await optedIn();
            await optedIn();
            await optedIn();
            expect(await run(ist('2026-12-05T21:00:00'), 2)).toEqual({ sent: 3, failed: 0 });
        });
    });
});
