import { describe, expect, it } from 'vitest';
import { followUpLine, formatFollowUpDay } from './followUp';

describe('follow-up text', () => {
    it('shows the calendar day as given, whatever the browser time zone', () => {
        expect(formatFollowUpDay('2026-12-10')).toBe('Thu, 10 Dec 2026');
    });

    it('prefers the day and note, falls back to old "in N days" notes, else nothing', () => {
        expect(followUpLine({ followUpOn: '2026-12-10', followUpNote: 'Repeat HbA1c', followUpDays: null })).toBe('Follow-up on Thu, 10 Dec 2026: Repeat HbA1c');
        expect(followUpLine({ followUpOn: '2026-12-10' })).toBe('Follow-up on Thu, 10 Dec 2026');
        expect(followUpLine({ followUpDays: 7 })).toBe('Follow-up advised in 7 days');
        expect(followUpLine({ followUpDays: null })).toBeNull();
        expect(followUpLine(null)).toBeNull();
    });
});
