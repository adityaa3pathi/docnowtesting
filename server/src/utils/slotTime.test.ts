import { describe, expect, it } from 'vitest';
import { formatSlotTime } from './slotTime';

describe('formatSlotTime', () => {
    it('turns plainly 24-hour slots (seconds, or hours 0 and 13-23) into AM/PM', () => {
        expect(formatSlotTime('08:00:00')).toBe('8:00 AM');
        expect(formatSlotTime('11:00:00 – 12:00:00')).toBe('11:00 AM – 12:00 PM');
        expect(formatSlotTime('18:00:00 - 19:00:00')).toBe('6:00 PM - 7:00 PM');
        expect(formatSlotTime('12:00 - 13:00')).toBe('12:00 PM - 1:00 PM');
        expect(formatSlotTime('18:00 to 19:00')).toBe('6:00 PM to 7:00 PM');
        expect(formatSlotTime('00:30')).toBe('12:30 AM');
    });

    it('tidies slots whose every time carries AM/PM', () => {
        expect(formatSlotTime('07:30 AM - 08:30 AM')).toBe('7:30 AM - 8:30 AM');
        expect(formatSlotTime('9:00 am to 10:00 am')).toBe('9:00 AM to 10:00 AM');
        expect(formatSlotTime('12:00 p.m.')).toBe('12:00 PM');
        expect(formatSlotTime('11:30 AM - 12:30 PM')).toBe('11:30 AM - 12:30 PM');
    });

    it('never guesses the half of the day', () => {
        expect(formatSlotTime('1:00 - 2:00 PM')).toBe('1:00 - 2:00 PM');
        expect(formatSlotTime('07:30 AM - 14:00')).toBe('07:30 AM - 14:00');
        expect(formatSlotTime('04:00 - 05:00')).toBe('04:00 - 05:00');
        expect(formatSlotTime('9:30')).toBe('9:30');
        expect(formatSlotTime('06:00:00 - 07:00:00 (PM)')).toBe('06:00:00 - 07:00:00 (PM)');
    });

    it('leaves anything that is not just a time or a range exactly as written', () => {
        for (const t of ['12:00 noon', '08:00 hrs', '08:00:00Z', '08:00:00.000', '11:00:00 – 12:00:00 IST', '07:30 AM onwards',
            'Slot:18:00 - 19:00', '18:00 (+05:30)', '2026-12-01T18:00:00', '7.30 - 18:00', '25:00 - 13:00', '23:00 - 24:00',
            '13:00 PM - 14:00 PM', '00:30 AM - 01:30 AM', '(07:30 AM - 08:30 AM)', 'Camp',
            '11:00:00 – 12:00:00 (Morning)', '08:00:99']) {
            expect(formatSlotTime(t)).toBe(t);
        }
    });

    it('drops bare slot ids', () => {
        expect(formatSlotTime('48213')).toBe('');
        expect(formatSlotTime('')).toBe('');
        expect(formatSlotTime(null)).toBe('');
    });
});
