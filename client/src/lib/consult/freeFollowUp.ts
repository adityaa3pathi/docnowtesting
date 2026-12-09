/**
 * Free follow-up (2026-12-09): one free visit with the same doctor within 7 days of a completed
 * visit; one free rebook within 30 days if the doctor misses it; a query if they miss that too.
 * The server decides; these helpers only build links, filter times and word the card.
 */
import { formatFollowUpDay } from './followUp';
import type { FreeFollowUp, Slot } from './types';

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
export const QUERY_MIN = 10;
export const QUERY_MAX = 1000;

/** The instant an IST day (YYYY-MM-DD) ends: midnight IST at the start of the next day. */
export function istDayEnd(day: string): number {
    const t = Date.parse(`${day}T00:00:00Z`);
    return Number.isNaN(t) ? NaN : t + DAY_MS - IST_OFFSET_MS;
}

/** The doctor page, set up to pick a free follow-up time for this person. */
export function freeFollowUpHref(f: { visitId: string; doctorId: string; patientId: string; until: string }): string {
    const q = new URLSearchParams({ patientId: f.patientId, followUpOf: f.visitId, until: f.until });
    return `/consult/doctors/${f.doctorId}?${q}`;
}

/** Times the free follow-up may take: those starting before the window's last day ends. */
export function slotsInWindow<S extends Pick<Slot, 'startsAt'>>(slots: S[], until: string | null): S[] {
    if (!until) return slots;
    const end = istDayEnd(until);
    if (Number.isNaN(end)) return slots;
    return slots.filter((s) => Date.parse(s.startsAt) < end);
}

/** A free-follow-up link carries both params, and the window day must be a real day. */
export function followUpParams(params: { get(name: string): string | null }): { followUpOf: string; until: string } | null {
    const followUpOf = params.get('followUpOf');
    const until = params.get('until');
    if (!followUpOf || !until || Number.isNaN(istDayEnd(until))) return null;
    return { followUpOf, until };
}

export type FollowUpCardText = { title: string; body: string };

/** What the card says, or null when there is nothing to show (used, expired). */
export function freeFollowUpText(f: FreeFollowUp, doctorName: string): FollowUpCardText | null {
    switch (f.state) {
        case 'AVAILABLE':
            return f.kind === 'REBOOK'
                ? {
                    title: 'Book your free follow-up again',
                    body: `${doctorName} missed your follow-up, so you can book one more free follow-up with them by ${formatFollowUpDay(f.until)}.`,
                }
                : {
                    title: 'Free follow-up',
                    body: `Book a follow-up with ${doctorName} at no charge by ${formatFollowUpDay(f.until)}.`,
                };
        case 'BOOKED':
            return { title: f.kind === 'REBOOK' ? 'Free follow-up booked again' : 'Free follow-up booked', body: '' };
        case 'QUERY':
            return {
                title: 'Tell us what happened',
                body: f.reason === 'MISSED_TWICE'
                    ? `${doctorName} missed your free follow-up twice. We're sorry. Send us a query and our team will get back to you.`
                    : `Your free rebooking window has ended. If ${doctorName} was not available, send us a query and our team will get back to you.`,
            };
        default:
            return null;
    }
}

export function queryProblem(message: string): string | null {
    const text = message.trim();
    if (text.length < QUERY_MIN) return `Please write at least ${QUERY_MIN} characters.`;
    if (text.length > QUERY_MAX) return `Please keep it under ${QUERY_MAX} characters.`;
    return null;
}
