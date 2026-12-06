import { describe, expect, it } from 'vitest';
import { formatSlotTime } from './slotTime';

describe('formatSlotTime', () => {
    it('turns plainly 24-hour slot times (seconds, or hours 0 and 13-23) into AM/PM', () => {
        expect(formatSlotTime('08:00:00')).toBe('8:00 AM');
        expect(formatSlotTime('11:00:00 – 12:00:00')).toBe('11:00 AM – 12:00 PM');
        expect(formatSlotTime('18:00:00 - 19:00:00')).toBe('6:00 PM - 7:00 PM');
        expect(formatSlotTime('12:00 - 13:00')).toBe('12:00 PM - 1:00 PM');
        expect(formatSlotTime('00:30')).toBe('12:30 AM');
    });

    it('tidies times that carry AM/PM', () => {
        expect(formatSlotTime('07:30 AM - 08:30 AM')).toBe('7:30 AM - 8:30 AM');
        expect(formatSlotTime('9:00 am - 10:00 am')).toBe('9:00 AM - 10:00 AM');
        expect(formatSlotTime('12:00 p.m.')).toBe('12:00 PM');
    });

    it('never guesses the half of the day', () => {
        // A shared suffix: the bare start stays as written, never "1:00 AM".
        expect(formatSlotTime('1:00 - 2:00 PM')).toBe('1:00 - 2:00 PM');
        expect(formatSlotTime('11:30 - 12:30 PM')).toBe('11:30 - 12:30 PM');
        // A manager's 12-hour label without a suffix could be morning or evening.
        expect(formatSlotTime('04:00 - 05:00')).toBe('04:00 - 05:00');
        expect(formatSlotTime('9:30')).toBe('9:30');
    });

    it('leaves times followed by words, a zone or fractions alone', () => {
        expect(formatSlotTime('12:00 noon')).toBe('12:00 noon');
        expect(formatSlotTime('08:00 hrs')).toBe('08:00 hrs');
        expect(formatSlotTime('08:00:00Z')).toBe('08:00:00Z');
        expect(formatSlotTime('08:00:00.000')).toBe('08:00:00.000');
    });

    it('converts ranges joined by a word, and never leaves a range in two styles', () => {
        expect(formatSlotTime('18:00 to 19:00')).toBe('6:00 PM to 7:00 PM');
        expect(formatSlotTime('9:00 am to 10:00 am')).toBe('9:00 AM to 10:00 AM');
        expect(formatSlotTime('11:00:00 – 12:00:00 IST')).toBe('11:00:00 – 12:00:00 IST');
        expect(formatSlotTime('07:30 AM onwards')).toBe('07:30 AM onwards');
    });

    it('drops bare slot ids and keeps other text', () => {
        expect(formatSlotTime('48213')).toBe('');
        expect(formatSlotTime('')).toBe('');
        expect(formatSlotTime(null)).toBe('');
        expect(formatSlotTime('Camp')).toBe('Camp');
        expect(formatSlotTime('25:00')).toBe('25:00');
    });
});
