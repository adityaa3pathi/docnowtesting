import { describe, expect, it } from 'vitest';
import {
    DEFAULT_TIMES, courseOf, dosePush, dueDose, dueRefill, hasDose, refillPush, refillWhatsApp, scheduleOf, timeError,
} from './consultations.medicineReminders';

/** An IST wall-clock time as an instant. */
const ist = (s: string) => new Date(`${s}+05:30`);
const med = (over: Record<string, unknown> = {}) => ({ name: 'Paracetamol', strength: '650 mg', doseTimes: ['MORNING', 'NIGHT'], durationDays: 5, ...over });

describe('courseOf', () => {
    it('starts at the first dose time after the prescription and counts days x times-a-day doses', () => {
        const c = courseOf(med(), ist('2026-12-05T10:00:00'))!;
        expect(c.first).toEqual({ day: '2026-12-05', slot: 'NIGHT' });
        // 10 doses: night of the 5th, then morning and night until the morning of the 10th.
        expect(c.last).toEqual({ day: '2026-12-10', slot: 'MORNING' });
        expect(c.refillOn).toBeNull();
    });

    it('starts the next day when the prescription comes after the last dose time', () => {
        const c = courseOf(med({ doseTimes: ['NIGHT'], durationDays: 7 }), ist('2026-12-05T22:00:00'))!;
        expect(c.first).toEqual({ day: '2026-12-06', slot: 'NIGHT' });
        expect(c.last).toEqual({ day: '2026-12-12', slot: 'NIGHT' });
    });

    it('starts at a dose time whose whole band is still ahead, so no person\'s times put a dose before the prescription', () => {
        // The night band opens at 18:00.
        expect(courseOf(med({ doseTimes: ['NIGHT'], durationDays: 1 }), ist('2026-12-05T17:59:00'))!.first.day).toBe('2026-12-05');
        expect(courseOf(med({ doseTimes: ['NIGHT'], durationDays: 1 }), ist('2026-12-05T18:00:00'))!.first.day).toBe('2026-12-06');
        // The morning band opens at 05:00: a 07:00 prescription starts at night even with the default 08:00 morning.
        expect(courseOf(med(), ist('2026-12-05T04:59:00'))!.first).toEqual({ day: '2026-12-05', slot: 'MORNING' });
        expect(courseOf(med(), ist('2026-12-05T07:00:00'))!.first).toEqual({ day: '2026-12-05', slot: 'NIGHT' });
        expect(DEFAULT_TIMES).toEqual({ MORNING: '08:00', AFTERNOON: '14:00', NIGHT: '21:00' });
    });

    it('sets the refill day two days before the last dose, for courses of 7 days or more only', () => {
        expect(courseOf(med({ durationDays: 7 }), ist('2026-12-05T04:00:00'))!).toMatchObject({
            last: { day: '2026-12-11', slot: 'NIGHT' }, refillOn: '2026-12-09',
        });
        expect(courseOf(med({ durationDays: 6 }), ist('2026-12-05T04:00:00'))!.refillOn).toBeNull();
    });

    it('cannot schedule a medicine without dose times or a number of days (old or "when needed")', () => {
        expect(courseOf(med({ doseTimes: [] }), ist('2026-12-05T10:00:00'))).toBeNull();
        expect(courseOf(med({ durationDays: null }), ist('2026-12-05T10:00:00'))).toBeNull();
        expect(courseOf({ name: 'Azithromycin', dose: '500 mg', frequency: 'Once a day', duration: '3 days' }, ist('2026-12-05T10:00:00'))).toBeNull();
        expect(courseOf(med({ doseTimes: ['NOON'] }), ist('2026-12-05T10:00:00'))).toBeNull();
    });

    it('knows which doses fall in the course', () => {
        const c = courseOf(med(), ist('2026-12-05T10:00:00'))!;
        expect(hasDose(c, { day: '2026-12-05', slot: 'MORNING' })).toBe(false);
        expect(hasDose(c, { day: '2026-12-05', slot: 'NIGHT' })).toBe(true);
        expect(hasDose(c, { day: '2026-12-07', slot: 'AFTERNOON' })).toBe(false);
        expect(hasDose(c, { day: '2026-12-10', slot: 'MORNING' })).toBe(true);
        expect(hasDose(c, { day: '2026-12-10', slot: 'NIGHT' })).toBe(false);
    });
});

describe('scheduleOf', () => {
    it('lists every medicine and ends on the last dose of the longest course', () => {
        const s = scheduleOf([med(), med({ name: 'Cetirizine', strength: '10 mg', doseTimes: ['NIGHT'], durationDays: 10 }), { name: 'ORS', frequency: 'When needed' }], ist('2026-12-05T10:00:00'));
        expect(s.items.map((i) => [i.title, !!i.course])).toEqual([['Paracetamol 650 mg', true], ['Cetirizine 10 mg', true], ['ORS', false]]);
        expect(s.endsOn).toBe('2026-12-14');
        expect(scheduleOf([{ name: 'ORS' }], new Date()).endsOn).toBeNull();
    });
});

describe('dueDose', () => {
    const items = scheduleOf([med(), med({ name: 'Cetirizine', doseTimes: ['NIGHT'], durationDays: 2 })], ist('2026-12-05T10:00:00')).items;
    const times = { ...DEFAULT_TIMES, NIGHT: '22:00' };

    it('is due from the person\'s time for 30 minutes, with every medicine due then', () => {
        expect(dueDose(items, times, ist('2026-12-05T21:59:00'), 'u1')).toBeNull();
        expect(dueDose(items, times, ist('2026-12-05T22:00:00'), 'u1')).toEqual({ kind: 'MED_2026-12-05_NIGHT_u1', day: '2026-12-05', slot: 'NIGHT', indexes: [0, 1] });
        expect(dueDose(items, times, ist('2026-12-05T22:29:00'), 'u1')?.indexes).toEqual([0, 1]);
        expect(dueDose(items, times, ist('2026-12-05T22:30:00'), 'u1')).toBeNull();
    });

    it('only sends the medicines whose course has a dose then', () => {
        expect(dueDose(items, times, ist('2026-12-07T22:05:00'), 'u1')?.indexes).toEqual([0]);
        expect(dueDose(items, times, ist('2026-12-06T08:05:00'), 'u1')).toMatchObject({ kind: 'MED_2026-12-06_MORNING_u1', indexes: [0] });
        expect(dueDose(items, times, ist('2026-12-06T14:05:00'), 'u1')).toBeNull();
        // After the course.
        expect(dueDose(items, times, ist('2026-12-10T22:05:00'), 'u1')).toBeNull();
    });
});

describe('dueRefill', () => {
    const items = scheduleOf([med({ durationDays: 7 }), med({ name: 'B', durationDays: 7 }), med({ name: 'C', durationDays: 3 })], ist('2026-12-05T04:00:00')).items;
    it('goes 10:00–20:00 IST on the refill day, for every course ending then', () => {
        expect(dueRefill(items, ist('2026-12-09T09:59:00'), 'u1')).toBeNull();
        expect(dueRefill(items, ist('2026-12-09T10:00:00'), 'u1')).toEqual({ kind: 'REFILL_2026-12-09_u1', day: '2026-12-09', lastDay: '2026-12-11', indexes: [0, 1] });
        expect(dueRefill(items, ist('2026-12-09T20:00:00'), 'u1')).toBeNull();
        expect(dueRefill(items, ist('2026-12-10T12:00:00'), 'u1')).toBeNull();
    });
});

describe('timeError', () => {
    it('keeps each time inside its band in 5-minute steps', () => {
        expect(timeError('MORNING', '05:00')).toBeNull();
        expect(timeError('MORNING', '11:00')).toBeNull();
        expect(timeError('MORNING', '04:55')).toMatch(/between 05:00 and 11:00/);
        expect(timeError('AFTERNOON', '11:30')).toMatch(/between 12:00 and 17:00/);
        expect(timeError('NIGHT', '22:30')).toBeNull();
        expect(timeError('NIGHT', '22:35')).toMatch(/between 18:00 and 22:30/);
        expect(timeError('MORNING', '08:07')).toMatch(/like 08:30/);
        expect(timeError('MORNING', '8:00')).toMatch(/like 08:30/);
        expect(timeError('NIGHT', '24:00')).toMatch(/like 08:30/);
    });
});

describe('messages', () => {
    const plan = (over: { relation?: string; userId?: string } = {}) => ({
        id: 'p1', userId: over.userId ?? 'u1', endsOn: new Date(),
        user: { mobile: '9999999999', name: 'Asha Rao', notificationPreference: null },
        consultation: {
            id: 'c1', userId: 'u1',
            patient: { name: 'Ravi Rao', relation: over.relation ?? 'SELF', phone: null, linkedUserId: null, linkDeclinedAt: null },
            doctor: { displayName: 'Meera Iyer' },
            prescriptions: [],
        },
    });

    it('never names a medicine on the lock screen', () => {
        const due = { kind: 'MED_2026-12-05_NIGHT_u1', day: '2026-12-05', slot: 'NIGHT' as const, indexes: [0, 1] };
        const p = dosePush(plan(), due);
        expect(p.title).toBe('Time for your night medicines');
        expect(p.body).toBe("2 medicines from Dr. Meera Iyer's prescription. Tap to see which.");
        expect(p.data.url).toBe('docnow://consult/medicines/c1');
        expect(JSON.stringify(p)).not.toMatch(/Paracetamol/);
        expect(dosePush(plan({ relation: 'Father' }), { ...due, indexes: [0] }).title).toBe("Time for Ravi's night medicine");
        // A family member who accepted the booking gets it as their own.
        expect(dosePush(plan({ relation: 'Father', userId: 'u2' }), due).title).toBe('Time for your night medicines');
    });

    it('says when the medicines end on the refill push and WhatsApp', () => {
        const due = { kind: 'REFILL_2026-12-09_u1', day: '2026-12-09', lastDay: '2026-12-11', indexes: [0] };
        expect(refillPush(plan(), due)).toMatchObject({
            title: 'Your medicines run out soon',
            body: "1 medicine from Dr. Meera Iyer's prescription ends on Fri, 11 Dec. Check with the doctor before you refill.",
        });
        expect(refillWhatsApp(plan({ relation: 'Father' }), due)).toEqual({
            body: ['Asha Rao', 'Dr. Meera Iyer', 'Ravi', 'Fri, 11 Dec'], path: 'consult/booking/c1?medicines=1',
        });
    });
});

describe('sendDueMedicineReminders', () => {
    it('keeps going past a plan whose database reads fail', async () => {
        const { sendDueMedicineReminders } = await import('./consultations.medicineReminders');
        const plan = (id: string) => ({
            id, userId: `u-${id}`, endsOn: new Date(),
            user: { mobile: '9999999999', name: 'Asha', notificationPreference: null },
            consultation: {
                id: `c-${id}`, userId: `u-${id}`,
                patient: { name: 'Asha', relation: 'SELF', phone: null, linkedUserId: null, linkDeclinedAt: null },
                doctor: { displayName: 'Meera Iyer' },
                prescriptions: [{ medicines: [med()], issuedAt: ISSUED_AT, voidedAt: null }],
            },
        });
        const created: string[] = [];
        const db = {
            medicineReminderPlan: { findMany: async () => [plan('a'), plan('b')] },
            consultationNotification: {
                findMany: async ({ where }: { where: { consultationId: string } }) => {
                    if (where.consultationId === 'c-a') throw new Error('connection reset');
                    return [];
                },
                create: async ({ data }: { data: { consultationId: string } }) => void created.push(data.consultationId),
                update: async () => undefined,
            },
            pushToken: { findMany: async () => [{ token: 'ExponentPushToken[x]' }], deleteMany: async () => undefined },
        };
        const pushSend = async (messages: unknown[]) => messages.map((_, i) => ({ status: 'ok' as const, id: `t${i}` }));
        const res = await sendDueMedicineReminders({ db: db as never, now: ist('2026-12-05T21:00:00'), pushSend, template: null });
        expect(res).toEqual({ sent: 1, failed: 1 });
        expect(created).toEqual(['c-b']);
    });
});
const ISSUED_AT = ist('2026-12-05T10:00:00');
