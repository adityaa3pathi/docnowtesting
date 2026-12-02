/** P12 S1: follow-up days (IST), the day-before reminder window, and the reminder texts. */
import { describe, expect, it } from 'vitest';
import { checkFollowUpDay, dayToDate, followUpKey, followUpPush, followUpRange, followUpReminderDue, followUpWhatsApp, istDay, noteOut } from './consultations.followUps';

/** An IST wall-clock time as an instant. */
const ist = (s: string) => new Date(`${s}+05:30`);

describe('IST days', () => {
    it('reads the IST calendar day, not the UTC one', () => {
        expect(istDay(ist('2026-12-02T00:10:00'))).toBe('2026-12-02'); // 1 Dec 18:40 UTC
        expect(istDay(ist('2026-12-01T23:59:00'))).toBe('2026-12-01');
    });

    it('accepts only real days', () => {
        expect(dayToDate('2026-12-02')?.toISOString()).toBe('2026-12-02T00:00:00.000Z');
        for (const bad of ['2026-02-30', '2026-13-01', '02-12-2026', '2026-12-2', '']) expect(dayToDate(bad)).toBeNull();
    });

    it('sends notes with the day as YYYY-MM-DD', () => {
        expect(noteOut({ advice: 'rest', followUpOn: new Date('2026-12-09T00:00:00Z') })).toEqual({ advice: 'rest', followUpOn: '2026-12-09' });
        expect(noteOut({ followUpOn: null })).toEqual({ followUpOn: null });
    });
});

describe('the days a doctor may pick', () => {
    const visit = ist('2026-12-01T23:30:00');

    it('runs from the day after the visit to a year after it', () => {
        expect(followUpRange(visit, ist('2026-12-01T23:45:00'))).toEqual({ min: '2026-12-02', max: '2027-12-01' });
    });

    it('never allows today or earlier when the notes are written days later', () => {
        expect(followUpRange(visit, ist('2026-12-05T09:00:00')).min).toBe('2026-12-06');
    });

    it('refuses a past, too-far or impossible day with a reason', () => {
        const now = ist('2026-12-01T23:45:00');
        expect(checkFollowUpDay('2026-12-02', visit, now).toISOString()).toBe('2026-12-02T00:00:00.000Z');
        expect(() => checkFollowUpDay('2026-12-01', visit, now)).toThrow('after today');
        expect(() => checkFollowUpDay('2027-12-02', visit, now)).toThrow('at most a year');
        expect(() => checkFollowUpDay('2026-02-30', visit, now)).toThrow('real date');
    });
});

describe('the day-before reminder window', () => {
    const day = '2026-12-10';
    const due = (s: string) => followUpReminderDue(day, ist(s));

    it('opens at 10:00 IST the day before and closes at 20:00 IST on the day', () => {
        expect(due('2026-12-09T09:59:00')).toBe(false);
        expect(due('2026-12-09T10:00:00')).toBe(true);
        expect(due('2026-12-10T19:59:00')).toBe(true);
        expect(due('2026-12-10T20:00:00')).toBe(false);
    });

    it('keeps quiet between 21:00 and 08:00 IST (a missed send waits for the morning)', () => {
        expect(due('2026-12-09T20:59:00')).toBe(true);
        expect(due('2026-12-09T21:00:00')).toBe(false);
        expect(due('2026-12-10T03:00:00')).toBe(false);
        expect(due('2026-12-10T07:59:00')).toBe(false);
        expect(due('2026-12-10T08:00:00')).toBe(true);
    });

    it('is never due for an impossible day', () => {
        expect(followUpReminderDue('2026-02-30', ist('2026-03-01T10:00:00'))).toBe(false);
    });

    it('keys the outbox per day, so a moved follow-up is reminded again', () => {
        expect(followUpKey(day)).toBe('FOLLOW_UP_DUE_2026-12-10');
    });
});

describe('reminder texts', () => {
    const row = (relation: string, patient = 'Kamla Devi') => ({
        followUpOn: new Date('2026-12-10T00:00:00Z'), followUpNote: 'Bring the sugar log',
        consultation: {
            id: 'c1', status: 'COMPLETED', startsAt: ist('2026-12-01T10:00:00'), doctorId: 'd1', patientId: 'p1', userId: 'u1',
            user: { mobile: '9000000003', name: 'Ravi Kumar' }, doctor: { displayName: 'Meera Rao' }, patient: { name: patient, relation },
        },
    });

    it('WhatsApp greets the booker, names the family member, and links the booking with ?followup=1', () => {
        expect(followUpWhatsApp(row('Mother'), '2026-12-10')).toEqual({
            body: ['Ravi Kumar', 'Dr. Meera Rao', 'Kamla', 'Thu, 10 Dec'], path: 'consult/booking/c1?followup=1',
        });
        expect(followUpWhatsApp(row('Self', 'Ravi Kumar'), '2026-12-10').body[2]).toBe('you');
    });

    it('says "today" when a missed day-before window sends it on the day', () => {
        expect(followUpPush(row('Mother'), '2026-12-10', ist('2026-12-10T08:00:00')).title).toBe("Kamla's follow-up is due today");
        expect(followUpPush(row('Self', 'Ravi Kumar'), '2026-12-10', ist('2026-12-09T23:59:00')).title).toBe('Your follow-up is due tomorrow');
    });

    it('push opens the follow-up deep link and keeps the note off the lock screen', () => {
        const m = followUpPush(row('Mother'), '2026-12-10', ist('2026-12-09T10:00:00'));
        expect(m.title).toBe("Kamla's follow-up is due tomorrow");
        expect(m.body).toBe('Dr. Meera Rao asked to see Kamla again on Thu, 10 Dec. Tap to book.');
        expect(m.body).not.toContain('sugar');
        expect(m.data).toMatchObject({ url: 'docnow://consult/follow-up/c1', channelId: 'reminders', kind: 'FOLLOW_UP_DUE' });
        expect(followUpPush(row('Self', 'Ravi Kumar'), '2026-12-10', ist('2026-12-09T10:00:00')).title).toBe('Your follow-up is due tomorrow');
    });
});
