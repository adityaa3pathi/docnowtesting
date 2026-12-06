import { describe, expect, it } from 'vitest';
import { formatDateTime, upperAmPm } from './formatters';

describe('upperAmPm', () => {
    it('capitalises am/pm and leaves other words alone', () => {
        expect(upperAmPm('7 Dec, 9:00 am')).toBe('7 Dec, 9:00 AM');
        expect(upperAmPm('9:00 pm')).toBe('9:00 PM');
        expect(upperAmPm('Camp at Ambala, 10:00 am')).toBe('Camp at Ambala, 10:00 AM');
        expect(upperAmPm('Spam pmt')).toBe('Spam pmt');
    });

    it('works on the en-IN date-time text, which may put a narrow space before am/pm', () => {
        expect(formatDateTime('2026-12-07T03:30:00Z')).toMatch(/\b(AM|PM)$/);
        expect(formatDateTime('2026-12-07T03:30:00Z')).not.toMatch(/\b(am|pm)\b/);
    });
});
