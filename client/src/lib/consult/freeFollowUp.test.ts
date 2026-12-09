import { describe, expect, it } from 'vitest';
import { followUpParams, freeFollowUpHref, freeFollowUpText, istDayEnd, queryProblem, slotsInWindow } from './freeFollowUp';
import type { FreeFollowUp } from './types';

const base = { visitId: 'v1', doctorId: 'd1', patientId: 'p1' };

describe('free follow-up helpers', () => {
    it('ends an IST day at IST midnight', () => {
        expect(new Date(istDayEnd('2026-12-08')).toISOString()).toBe('2026-12-08T18:30:00.000Z');
        expect(istDayEnd('nope')).toBeNaN();
    });

    it('links to the doctor page with the person, the visit and the last day', () => {
        expect(freeFollowUpHref({ ...base, until: '2026-12-08' })).toBe('/consult/doctors/d1?patientId=p1&followUpOf=v1&until=2026-12-08');
    });

    it('keeps only times that start before the window ends', () => {
        const slots = [{ startsAt: '2026-12-08T18:00:00.000Z' }, { startsAt: '2026-12-08T18:30:00.000Z' }];
        expect(slotsInWindow(slots, '2026-12-08')).toEqual([slots[0]]);
        expect(slotsInWindow(slots, null)).toEqual(slots);
    });

    it('reads both link params, or none', () => {
        const p = (q: string) => new URLSearchParams(q);
        expect(followUpParams(p('followUpOf=v1&until=2026-12-08'))).toEqual({ followUpOf: 'v1', until: '2026-12-08' });
        expect(followUpParams(p('followUpOf=v1'))).toBeNull();
        expect(followUpParams(p('followUpOf=v1&until=soon'))).toBeNull();
    });

    it('words each state, and hides used and expired ones', () => {
        const free: FreeFollowUp = { ...base, state: 'AVAILABLE', kind: 'FREE', until: '2026-12-08', untilAt: '', doctorMissedAt: null };
        expect(freeFollowUpText(free, 'Dr Meera')).toEqual({ title: 'Free follow-up', body: 'Book a follow-up with Dr Meera at no charge by Tue, 8 Dec 2026.' });
        expect(freeFollowUpText({ ...free, kind: 'REBOOK' }, 'Dr Meera')?.body).toMatch(/missed your follow-up/);
        expect(freeFollowUpText({ ...base, state: 'QUERY', reason: 'MISSED_TWICE', canRaiseQuery: true, query: null }, 'Dr Meera')?.body).toMatch(/twice/);
        expect(freeFollowUpText({ ...base, state: 'USED', consultationId: 'c' }, 'Dr Meera')).toBeNull();
        expect(freeFollowUpText({ ...base, state: 'EXPIRED', until: '2026-12-08' }, 'Dr Meera')).toBeNull();
    });

    it('checks the query length', () => {
        expect(queryProblem(' short ')).toMatch(/at least 10/);
        expect(queryProblem('x'.repeat(1001))).toMatch(/under 1000/);
        expect(queryProblem('The doctor did not come')).toBeNull();
    });
});
