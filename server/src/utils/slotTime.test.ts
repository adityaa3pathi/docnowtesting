import { describe, expect, it } from 'vitest';
import { formatSlotTime } from './slotTime';

describe('formatSlotTime', () => {
    it('turns 24-hour slot times, with or without seconds, into AM/PM', () => {
        expect(formatSlotTime('08:00:00')).toBe('8:00 AM');
        expect(formatSlotTime('11:00:00 – 12:00:00')).toBe('11:00 AM – 12:00 PM');
        expect(formatSlotTime('00:30')).toBe('12:30 AM');
        expect(formatSlotTime('18:45:00')).toBe('6:45 PM');
    });

    it('tidies slots that already say AM/PM', () => {
        expect(formatSlotTime('07:30 AM - 08:30 AM')).toBe('7:30 AM - 8:30 AM');
        expect(formatSlotTime('9:00 am - 10:00 am')).toBe('9:00 AM - 10:00 AM');
        expect(formatSlotTime('12:00 p.m.')).toBe('12:00 PM');
    });

    it('drops bare slot ids and keeps other text', () => {
        expect(formatSlotTime('48213')).toBe('');
        expect(formatSlotTime('')).toBe('');
        expect(formatSlotTime(null)).toBe('');
        expect(formatSlotTime('Camp')).toBe('Camp');
        expect(formatSlotTime('25:00')).toBe('25:00');
    });
});
