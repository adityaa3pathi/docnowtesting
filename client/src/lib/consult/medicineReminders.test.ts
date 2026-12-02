import { describe, expect, it } from 'vitest';
import { clockLabel, courseLine, remindersStatus, slotsLine, type MedicineReminders } from './medicineReminders';

const times = { MORNING: '08:00', AFTERNOON: '14:00', NIGHT: '21:00' };

describe('medicine reminder wording', () => {
    it('writes clock times the Indian way', () => {
        expect(clockLabel('08:30')).toBe('8:30 am');
        expect(clockLabel('12:00')).toBe('12:00 pm');
        expect(clockLabel('21:00')).toBe('9:00 pm');
        expect(clockLabel('00:15')).toBe('12:15 am');
    });

    it('lists the dose times with the person\'s clock', () => {
        expect(slotsLine(['MORNING', 'NIGHT'], times)).toBe('Morning and night (8:00 am, 9:00 pm)');
        expect(slotsLine(['MORNING', 'AFTERNOON', 'NIGHT'], times)).toBe('Morning, afternoon and night (8:00 am, 2:00 pm, 9:00 pm)');
        expect(slotsLine(['NIGHT'], times)).toBe('Night (9:00 pm)');
    });

    it('says when a course starts and ends', () => {
        expect(courseLine({ slots: ['MORNING', 'NIGHT'], days: 5, first: { day: '2026-12-05', slot: 'NIGHT' }, last: { day: '2026-12-10', slot: 'MORNING' }, refillOn: null }))
            .toBe('Night of Sat, 5 Dec to morning of Thu, 10 Dec');
        expect(courseLine({ slots: ['NIGHT'], days: 1, first: { day: '2026-12-05', slot: 'NIGHT' }, last: { day: '2026-12-05', slot: 'NIGHT' }, refillOn: null }))
            .toBe('Night of Sat, 5 Dec');
    });

    it('explains the switch in every state', () => {
        const base: MedicineReminders = {
            enabled: false, medicineRemindersOn: true, times, medicines: [], endsOn: '2026-12-10', ended: false, today: '2026-12-05',
            refill: { daysBefore: 2, minCourseDays: 7 },
        };
        expect(remindersStatus(base)).toBe('Get a reminder at each dose time until Thu, 10 Dec.');
        expect(remindersStatus({ ...base, enabled: true })).toMatch(/^On until Thu, 10 Dec\. .* one 2 days before a course of 7 days or more/);
        expect(remindersStatus({ ...base, enabled: true, medicineRemindersOn: false })).toMatch(/turned off in your notification settings/);
        expect(remindersStatus({ ...base, ended: true })).toBe('This course of medicines has ended.');
        expect(remindersStatus({ ...base, endsOn: null })).toMatch(/nothing to remind/);
    });
});
