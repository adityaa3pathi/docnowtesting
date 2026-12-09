import { describe, expect, it } from 'vitest';
import { dayEnd, doctorMissed, followUpState, lastDay } from './consultations.freeFollowUp';

// 10:00 IST on 1 Dec 2026 = 04:30 UTC.
const visitAt = new Date('2026-12-01T04:30:00.000Z');
const root = { id: 'v', status: 'COMPLETED', startsAt: visitAt, endedAt: new Date('2026-12-01T04:50:00.000Z'), followUpOfId: null };
const at = (iso: string) => new Date(iso);
let n = 0;
const f = (status: string, startsAt: string, cancelReason: string | null = null) => ({ id: `f${++n}`, status, startsAt: at(startsAt), cancelReason, createdAt: at(startsAt) });

describe('window days', () => {
    it('counts IST days and ends at IST midnight', () => {
        expect(lastDay(visitAt, 7)).toBe('2026-12-08');
        // 23:00 IST on 1 Dec is still 1 Dec in IST (17:30 UTC).
        expect(lastDay(at('2026-12-01T17:30:00.000Z'), 7)).toBe('2026-12-08');
        // 00:30 IST on 2 Dec (19:00 UTC on 1 Dec) is the 2nd.
        expect(lastDay(at('2026-12-01T19:00:00.000Z'), 7)).toBe('2026-12-09');
        expect(dayEnd('2026-12-08').toISOString()).toBe('2026-12-08T18:30:00.000Z');
    });
});

describe('doctorMissed', () => {
    it('is a doctor no-show or a cancel because the doctor was late', () => {
        expect(doctorMissed({ status: 'NO_SHOW_DOCTOR', cancelReason: null })).toBe(true);
        expect(doctorMissed({ status: 'CANCELLED', cancelReason: 'DOCTOR_LATE' })).toBe(true);
        expect(doctorMissed({ status: 'CANCELLED', cancelReason: 'DOCTOR_NO_SHOW' })).toBe(true);
        expect(doctorMissed({ status: 'CANCELLED', cancelReason: 'Busy that day' })).toBe(false);
        expect(doctorMissed({ status: 'NO_SHOW_PATIENT', cancelReason: null })).toBe(false);
    });
});

describe('followUpState', () => {
    const now = at('2026-12-03T06:00:00.000Z');

    it('offers nothing for a visit that is not completed, or that is itself a follow-up', () => {
        expect(followUpState({ ...root, status: 'CONFIRMED' }, [], null, now)).toBeNull();
        expect(followUpState({ ...root, status: 'NO_SHOW_DOCTOR' }, [], null, now)).toBeNull();
        expect(followUpState({ ...root, followUpOfId: 'x' }, [], null, now)).toBeNull();
    });

    it('is free for 7 IST days after the visit, then expired', () => {
        expect(followUpState(root, [], null, now)).toMatchObject({ state: 'AVAILABLE', kind: 'FREE', until: '2026-12-08' });
        expect(followUpState(root, [], null, at('2026-12-08T18:29:59.000Z'))).toMatchObject({ state: 'AVAILABLE' });
        expect(followUpState(root, [], null, at('2026-12-08T18:30:00.000Z'))).toEqual({ state: 'EXPIRED', until: '2026-12-08' });
    });

    it('a patient cancel gives the free visit back; a booked one shows as booked', () => {
        expect(followUpState(root, [f('CANCELLED', '2026-12-05T05:00:00Z', 'Busy')], null, now)).toMatchObject({ state: 'AVAILABLE', kind: 'FREE' });
        const live = f('CONFIRMED', '2026-12-05T05:00:00Z');
        expect(followUpState(root, [live], null, now)).toEqual({ state: 'BOOKED', kind: 'FREE', booked: { consultationId: live.id, startsAt: live.startsAt } });
    });

    it('is used once the follow-up happened or the patient missed it', () => {
        expect(followUpState(root, [f('COMPLETED', '2026-12-05T05:00:00Z')], null, now)).toMatchObject({ state: 'USED' });
        expect(followUpState(root, [f('NO_SHOW_PATIENT', '2026-12-05T05:00:00Z')], null, now)).toMatchObject({ state: 'USED' });
    });

    it('after the doctor misses the follow-up: one rebook within 30 IST days of the miss, even past the 7 days', () => {
        const miss = f('NO_SHOW_DOCTOR', '2026-12-07T05:00:00Z');
        const later = at('2026-12-20T06:00:00.000Z');
        expect(followUpState(root, [miss], null, later)).toEqual({ state: 'AVAILABLE', kind: 'REBOOK', until: '2027-01-06', untilAt: dayEnd('2027-01-06'), doctorMissedAt: miss.startsAt });
        const rebook = f('CONFIRMED', '2026-12-22T05:00:00Z');
        expect(followUpState(root, [miss, rebook], null, later)).toMatchObject({ state: 'BOOKED', kind: 'REBOOK' });
        expect(followUpState(root, [miss, f('COMPLETED', '2026-12-22T05:00:00Z')], null, later)).toMatchObject({ state: 'USED' });
    });

    it('a doctor-late cancel counts as a miss too', () => {
        expect(followUpState(root, [f('CANCELLED', '2026-12-07T05:00:00Z', 'DOCTOR_LATE')], null, now)).toMatchObject({ state: 'AVAILABLE', kind: 'REBOOK' });
    });

    it('opens a query when the doctor misses the rebook, or the 30 days run out', () => {
        const q = { id: 'q', status: 'OPEN' as const, message: 'Doctor never came', reply: null, createdAt: now, repliedAt: null, resolvedAt: null };
        const two = [f('NO_SHOW_DOCTOR', '2026-12-07T05:00:00Z'), f('NO_SHOW_DOCTOR', '2026-12-22T05:00:00Z')];
        expect(followUpState(root, two, null, at('2026-12-23T00:00:00Z'))).toEqual({ state: 'QUERY', reason: 'MISSED_TWICE', query: null });
        expect(followUpState(root, two, q, at('2026-12-23T00:00:00Z'))).toEqual({ state: 'QUERY', reason: 'MISSED_TWICE', query: q });
        expect(followUpState(root, [f('NO_SHOW_DOCTOR', '2026-12-07T05:00:00Z')], null, at('2027-01-06T18:30:00.000Z')))
            .toEqual({ state: 'QUERY', reason: 'REBOOK_EXPIRED', query: null });
    });
});
