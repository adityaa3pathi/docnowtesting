/**
 * P12 S1 against real Postgres: the doctor's follow-up day and note, the patient's booking view
 * ("Book follow-up", then "booked"), and the day-before reminder sent once per channel.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { consistencyViolations, describeDb, makeConsultation, makeDoctor, makePatient, makeSlot, makeUser, resetConsultData, testDb } from './test/db';
import { serve, tokenFor, useTestJwtSecret } from './test/http';
import type { ExpoMessage, ExpoTicket } from '../../services/expoPush';

useTestJwtSecret();

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** An IST wall-clock time as an instant. */
const ist = (s: string) => new Date(`${s}+05:30`);

describeDb('follow-ups (real Postgres)', () => {
    let followUps: typeof import('./consultations.followUps');
    let patientApp: { url: string; close: () => Promise<void> };
    let doctorApp: { url: string; close: () => Promise<void> };

    beforeAll(async () => {
        followUps = await import('./consultations.followUps');
        patientApp = await serve('/consult', (await import('./consultations.routes')).consultPatientRoutes);
        doctorApp = await serve('/doctor', (await import('./doctors.routes')).doctorRoutes);
    });
    afterAll(async () => {
        await Promise.all([patientApp?.close(), doctorApp?.close()]);
        await testDb?.$disconnect();
    });
    beforeEach(async () => {
        await resetConsultData();
    });
    afterEach(async () => {
        expect(await consistencyViolations()).toEqual([]);
    });

    async function call(app: { url: string }, method: string, path: string, user: { id: string }, body?: unknown) {
        const u = await testDb.user.findUniqueOrThrow({ where: { id: user.id } });
        const res = await fetch(`${app.url}${path}`, {
            method,
            headers: { authorization: `Bearer ${tokenFor(u)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    }

    /** A visit with one doctor for one person; started two hours ago unless said otherwise. */
    async function visit(opts: { status?: 'COMPLETED' | 'IN_PROGRESS' | 'CONFIRMED' | 'CANCELLED'; startsInMinutes?: number; doctor?: Awaited<ReturnType<typeof makeDoctor>>; user?: { id: string }; patientId?: string } = {}) {
        const doctor = opts.doctor ?? (await makeDoctor());
        const user = opts.user ?? (await makeUser());
        const patientId = opts.patientId ?? (await makePatient(user.id)).id;
        const status = opts.status ?? 'COMPLETED';
        const slot = await makeSlot(doctor.profile.id, opts.startsInMinutes ?? -2 * 60, status === 'CANCELLED' ? 'AVAILABLE' : 'BOOKED');
        const c = await makeConsultation({ userId: user.id, patientId, doctorId: doctor.profile.id, slotId: slot.id, startsAt: slot.startsAt, status });
        if (status === 'COMPLETED') await testDb.consultation.update({ where: { id: c.id }, data: { endedAt: new Date(Date.now() - HOUR) } });
        return { c, doctor, user, patientId };
    }
    const tomorrowIst = () => followUps.istDay(new Date(Date.now() + DAY));

    describe('the doctor sets a day and a note', () => {
        it('saves them, replaces an old days number, and reads them back as YYYY-MM-DD', async () => {
            const v = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            const notes = `/doctor/me/consultations/${v.c.id}/notes`;
            expect((await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpDays: 7 })).status).toBe(200);
            const day = tomorrowIst();
            const saved = await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: day, followUpNote: '  Bring the sugar log ' });
            expect(saved.status).toBe(200);
            expect(saved.body).toMatchObject({ followUpOn: day, followUpNote: 'Bring the sugar log', followUpDays: null });

            const record = await call(doctorApp, 'GET', `/doctor/me/consultations/${v.c.id}`, v.doctor.user);
            expect(record.body.note).toMatchObject({ followUpOn: day, followUpNote: 'Bring the sugar log' });
            expect(record.body.followUpRange.min).toBe(day);
        });

        it('refuses a day that is not after today, or more than a year out, and saves nothing', async () => {
            const v = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            const notes = `/doctor/me/consultations/${v.c.id}/notes`;
            const today = followUps.istDay(new Date());
            const past = await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: today });
            expect(past.status).toBe(400);
            expect(past.body.error).toMatch(/after today/);
            const far = followUps.istDay(new Date(Date.now() + 400 * DAY));
            expect((await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: far })).status).toBe(400);
            expect((await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: '2026-02-30' })).status).toBe(400);
            expect(await testDb.consultationNote.findUnique({ where: { consultationId: v.c.id } })).toBeNull();
        });

        it('clearing the day clears its note', async () => {
            const v = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            const notes = `/doctor/me/consultations/${v.c.id}/notes`;
            await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: tomorrowIst(), followUpNote: 'BP check' });
            const cleared = await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: null, followUpNote: 'ignored' });
            expect(cleared.body).toMatchObject({ followUpOn: null, followUpNote: null });
        });

        it('notes stay editable as an unchanged day nears; a changed day is still checked', async () => {
            const v = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            const prescription = await import('./consultations.prescription');
            const day = tomorrowIst();
            await prescription.saveNotes(v.doctor.profile.id, v.c.id, { followUpOn: day, followUpNote: 'BP check' });
            // On the follow-up day itself the same day is re-sent with an edited advice.
            const onTheDay = new Date(Date.now() + DAY);
            await expect(prescription.saveNotes(v.doctor.profile.id, v.c.id, { advice: 'Walk daily', followUpOn: day, followUpNote: 'BP check' }, onTheDay))
                .resolves.toMatchObject({ advice: 'Walk daily', followUpOn: day });
            await expect(prescription.saveNotes(v.doctor.profile.id, v.c.id, { followUpOn: followUps.istDay(new Date()) }, onTheDay))
                .rejects.toMatchObject({ status: 400 });
        });

        it('keeps a follow-up note only with a day', async () => {
            const v = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            const notes = `/doctor/me/consultations/${v.c.id}/notes`;
            const alone = await call(doctorApp, 'PUT', notes, v.doctor.user, { advice: 'Rest', followUpNote: 'Review sugar' });
            expect(alone.body).toMatchObject({ advice: 'Rest', followUpNote: null });
            await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpOn: tomorrowIst() });
            expect((await call(doctorApp, 'PUT', notes, v.doctor.user, { followUpNote: 'Review sugar' })).body).toMatchObject({ followUpNote: 'Review sugar' });
        });

        it('another doctor cannot set it', async () => {
            const v = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            const other = await makeDoctor();
            expect((await call(doctorApp, 'PUT', `/doctor/me/consultations/${v.c.id}/notes`, other.user, { followUpOn: tomorrowIst() })).status).toBe(404);
        });
    });

    describe('the patient sees it on the booking', () => {
        const day = () => followUps.istDay(new Date(Date.now() + 7 * DAY));

        it('shows the day and note after the visit, then the booked follow-up once there is one', async () => {
            const v = await visit();
            await testDb.consultationNote.create({ data: { consultationId: v.c.id, followUpOn: followUps.dayToDate(day())!, followUpNote: 'Repeat HbA1c' } });
            const first = await call(patientApp, 'GET', `/consult/bookings/${v.c.id}`, v.user);
            expect(first.body.followUp).toEqual({ on: day(), days: null, note: 'Repeat HbA1c', booked: null });

            // A visit with another doctor, or for someone else, is not the follow-up.
            await visit({ status: 'CONFIRMED', startsInMinutes: 3 * DAY / 60_000, user: v.user, patientId: v.patientId });
            await visit({ status: 'CONFIRMED', startsInMinutes: 3 * DAY / 60_000, doctor: v.doctor, user: v.user });
            expect((await call(patientApp, 'GET', `/consult/bookings/${v.c.id}`, v.user)).body.followUp.booked).toBeNull();

            const next = await visit({ status: 'CONFIRMED', startsInMinutes: 6 * DAY / 60_000, doctor: v.doctor, user: v.user, patientId: v.patientId });
            const after = await call(patientApp, 'GET', `/consult/bookings/${v.c.id}`, v.user);
            expect(after.body.followUp.booked).toMatchObject({ consultationId: next.c.id });
        });

        it('shows an old "in N days" note as days, and nothing before the visit is over', async () => {
            const v = await visit();
            await testDb.consultationNote.create({ data: { consultationId: v.c.id, followUpDays: 10 } });
            expect((await call(patientApp, 'GET', `/consult/bookings/${v.c.id}`, v.user)).body.followUp).toEqual({ on: null, days: 10, note: null, booked: null });

            const live = await visit({ status: 'IN_PROGRESS', startsInMinutes: -5 });
            await testDb.consultationNote.create({ data: { consultationId: live.c.id, followUpOn: followUps.dayToDate(day())! } });
            expect((await call(patientApp, 'GET', `/consult/bookings/${live.c.id}`, live.user)).body.followUp).toBeNull();
        });

        it('another user cannot read it', async () => {
            const v = await visit();
            await testDb.consultationNote.create({ data: { consultationId: v.c.id, followUpOn: followUps.dayToDate(day())!, followUpNote: 'Repeat HbA1c' } });
            const stranger = await makeUser();
            expect((await call(patientApp, 'GET', `/consult/bookings/${v.c.id}`, stranger)).status).toBe(404);
        });
    });

    describe('the day-before reminder', () => {
        const DAY_ON = '2026-12-10';
        const NOW = ist('2026-12-09T10:00:00');
        let whatsapp: { mobile: string; template: string; components: any[] }[];
        let pushes: ExpoMessage[];
        let failWhatsApp: number;

        beforeEach(() => {
            whatsapp = [];
            pushes = [];
            failWhatsApp = 0;
        });
        const send = async (mobile: string, template: string, _lang: string, components: any[]) => {
            if (failWhatsApp > 0) {
                failWhatsApp--;
                throw new Error('provider down');
            }
            whatsapp.push({ mobile, template, components });
            return { id: `wa_${whatsapp.length}` };
        };
        const pushSend = async (messages: ExpoMessage[]): Promise<ExpoTicket[]> => {
            pushes.push(...messages);
            return messages.map((_, i) => ({ status: 'ok', id: `tk_${pushes.length}_${i}` }));
        };
        const run = (now = NOW) => followUps.sendDueFollowUps({ send, pushSend, now, template: 'follow_up_tpl' });

        async function due(opts: Parameters<typeof visit>[0] = {}) {
            const v = await visit(opts);
            await testDb.consultationNote.create({ data: { consultationId: v.c.id, followUpOn: followUps.dayToDate(DAY_ON)!, followUpNote: 'Repeat HbA1c' } });
            await testDb.pushToken.create({ data: { userId: v.user.id, token: `ExponentPushToken[${v.c.id.slice(0, 12)}]`, platform: 'android' } });
            return v;
        }

        it('goes once by WhatsApp and once by push, never again on later runs (a restart re-runs it)', async () => {
            const v = await due();
            expect(await run()).toEqual({ sent: 2, failed: 0 });
            expect(await run(new Date(NOW.getTime() + 60_000))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-10T09:00:00'))).toEqual({ sent: 0, failed: 0 });
            expect(whatsapp).toHaveLength(1);
            expect(whatsapp[0].template).toBe('follow_up_tpl');
            expect(whatsapp[0].components[1].parameters[0].text).toBe(`consult/booking/${v.c.id}?followup=1`);
            expect(pushes).toHaveLength(1);
            expect(pushes[0].data.url).toBe(`docnow://consult/follow-up/${v.c.id}`);
            const rows = await testDb.consultationNotification.findMany({ where: { consultationId: v.c.id }, orderBy: { channel: 'asc' } });
            expect(rows.map((r) => [r.kind, r.channel, r.status])).toEqual([
                ['FOLLOW_UP_DUE_2026-12-10', 'push', 'SENT'],
                ['FOLLOW_UP_DUE_2026-12-10', 'whatsapp', 'SENT'],
            ]);
        });

        it('reaches every due note across pages, and a later run reads the outbox instead of sending', async () => {
            const visits = [await due(), await due(), await due(), await due(), await due()];
            const paged = (now = NOW) => followUps.sendDueFollowUps({ send, pushSend, now, template: 'follow_up_tpl', pageSize: 2 });
            expect(await paged()).toEqual({ sent: 10, failed: 0 });
            expect(new Set(whatsapp.map((w) => w.components[1].parameters[0].text))).toEqual(new Set(visits.map((v) => `consult/booking/${v.c.id}?followup=1`)));
            expect(await paged(new Date(NOW.getTime() + 60_000))).toEqual({ sent: 0, failed: 0 });
            expect(whatsapp).toHaveLength(5);
            expect(pushes).toHaveLength(5);
        });

        it('retries a failed WhatsApp on the next run without sending the push again', async () => {
            await due();
            failWhatsApp = 1;
            expect(await run()).toEqual({ sent: 1, failed: 1 });
            expect(await run(new Date(NOW.getTime() + 60_000))).toEqual({ sent: 1, failed: 0 });
            expect(whatsapp).toHaveLength(1);
            expect(pushes).toHaveLength(1);
        });

        it('waits outside the window and through the night', async () => {
            await due();
            expect(await run(ist('2026-12-09T09:59:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-09T22:00:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await run(ist('2026-12-10T20:00:00'))).toEqual({ sent: 0, failed: 0 });
            expect(await testDb.consultationNotification.count()).toBe(0);
        });

        it('is not sent once the follow-up is booked, or for a visit that did not complete', async () => {
            const v = await due();
            await visit({ status: 'CONFIRMED', startsInMinutes: 3 * DAY / 60_000, doctor: v.doctor, user: v.user, patientId: v.patientId });
            await due({ status: 'CANCELLED' });
            expect(await run()).toEqual({ sent: 0, failed: 0 });
            expect(whatsapp).toHaveLength(0);
            expect(pushes).toHaveLength(0);
        });

        it('reminds again when the doctor moves the follow-up to another day', async () => {
            const v = await due();
            await run();
            await testDb.consultationNote.update({ where: { consultationId: v.c.id }, data: { followUpOn: followUps.dayToDate('2026-12-12')! } });
            expect(await run(ist('2026-12-11T10:00:00'))).toEqual({ sent: 2, failed: 0 });
        });
    });
});
