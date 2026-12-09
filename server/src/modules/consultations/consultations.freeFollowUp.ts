/**
 * Free follow-up (Aditya, 2026-12-09).
 *
 * - A completed visit gives the booker ONE free follow-up with the same doctor, for the same
 *   person, starting by the end of the 7th IST day after the visit. The doctor sees it marked as a
 *   follow-up and earns nothing for it (feePaise 0; it was covered by the first fee).
 * - If the doctor misses that follow-up (no-show, or the patient cancels it because the doctor is
 *   late), the booker gets ONE free rebook with the same doctor, starting by the end of the 30th
 *   IST day after the missed time.
 * - If the doctor misses the rebook too, or the 30 days run out unused, the free rebooks stop and
 *   the booker can raise a query (one per visit), which staff answer on the manager Queries page.
 *
 * Every follow-up points at the original visit (followUpOfId), so the state is worked out from
 * that visit and its follow-ups alone. A missed ORIGINAL visit is refunded as before; it gives no
 * free follow-up.
 */
import { Prisma, PrismaClient, type ConsultQueryStatus } from '@prisma/client';
import { prisma } from '../../db';
import { logAlert } from '../../utils/logger';
import { DOCTOR_FAULT_REASONS } from './consultations.cancellation';
import { dayToDate, istDay } from './consultations.followUps';
import { DoctorError } from './doctors.status';

export const FREE_FOLLOW_UP_DAYS = 7;
export const REBOOK_DAYS = 30;
export const QUERY_MIN = 10;
export const QUERY_MAX = 1000;
const REPLY_MAX = 1000;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;

/** A follow-up that is on (booked, waiting, in the call). Free ones confirm at once, so no holds. */
const LIVE = ['PENDING_PAYMENT', 'CONFIRMED', 'RESCHEDULED', 'WAITING', 'IN_PROGRESS'] as const;
/** The follow-up took place (or the patient missed it): the free visit is used. */
const USED = ['COMPLETED', 'NO_SHOW_PATIENT'] as const;

type Db = Pick<PrismaClient, 'consultation' | 'consultQuery'>;
type Tx = Prisma.TransactionClient;

/** The last IST day a free follow-up may start on, `days` after the day of `at`. */
export const lastDay = (at: Date, days: number) => new Date(dayToDate(istDay(at))!.getTime() + days * DAY_MS).toISOString().slice(0, 10);
/** The instant that IST day ends (midnight IST at the start of the next day). */
export const dayEnd = (day: string) => new Date(dayToDate(day)!.getTime() + DAY_MS - IST_OFFSET_MS);

type FollowUpRow = { id: string; status: string; startsAt: Date; cancelReason: string | null; createdAt: Date };
type QueryRow = { id: string; status: ConsultQueryStatus; message: string; reply: string | null; createdAt: Date; repliedAt: Date | null; resolvedAt: Date | null };

/** The doctor missed this follow-up: settled as their no-show, or cancelled by the patient because the doctor was late. */
export function doctorMissed(f: Pick<FollowUpRow, 'status' | 'cancelReason'>): boolean {
    if (f.status === 'NO_SHOW_DOCTOR') return true;
    return (f.status === 'CANCELLED' || f.status === 'REFUNDED') && (DOCTOR_FAULT_REASONS as readonly string[]).includes(f.cancelReason ?? '');
}

export type FreeFollowUpState =
    /** Book free with this doctor until `until` (an IST day). `kind` REBOOK: after the doctor missed one. */
    | { state: 'AVAILABLE'; kind: 'FREE' | 'REBOOK'; until: string; untilAt: Date; doctorMissedAt: Date | null }
    | { state: 'BOOKED'; kind: 'FREE' | 'REBOOK'; booked: { consultationId: string; startsAt: Date } }
    | { state: 'USED'; consultationId: string }
    /** The 7 days passed without a follow-up. */
    | { state: 'EXPIRED'; until: string }
    /** The doctor missed the rebook too, or the 30 days ran out: no more free visits; a query instead. */
    | { state: 'QUERY'; reason: 'MISSED_TWICE' | 'REBOOK_EXPIRED'; query: QueryRow | null };

export type VisitRoot = { id: string; status: string; startsAt: Date; endedAt: Date | null; followUpOfId: string | null };

/** Pure: the free follow-up state of a completed visit from its follow-ups (any order). */
export function followUpState(root: VisitRoot, followUps: FollowUpRow[], query: QueryRow | null, now: Date): FreeFollowUpState | null {
    if (root.status !== 'COMPLETED' || root.followUpOfId) return null;
    const misses = followUps.filter(doctorMissed).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const kind = misses.length ? 'REBOOK' : 'FREE';
    const live = followUps.find((f) => (LIVE as readonly string[]).includes(f.status));
    if (live) return { state: 'BOOKED', kind, booked: { consultationId: live.id, startsAt: live.startsAt } };
    const used = followUps.find((f) => (USED as readonly string[]).includes(f.status));
    if (used) return { state: 'USED', consultationId: used.id };
    if (misses.length >= 2) return { state: 'QUERY', reason: 'MISSED_TWICE', query };
    if (misses.length === 1) {
        const until = lastDay(misses[0].startsAt, REBOOK_DAYS);
        const untilAt = dayEnd(until);
        if (now < untilAt) return { state: 'AVAILABLE', kind, until, untilAt, doctorMissedAt: misses[0].startsAt };
        return { state: 'QUERY', reason: 'REBOOK_EXPIRED', query };
    }
    const until = lastDay(root.endedAt ?? root.startsAt, FREE_FOLLOW_UP_DAYS);
    const untilAt = dayEnd(until);
    if (now < untilAt) return { state: 'AVAILABLE', kind, until, untilAt, doctorMissedAt: null };
    return { state: 'EXPIRED', until };
}

const rootSelect = { id: true, status: true, startsAt: true, endedAt: true, followUpOfId: true, userId: true, doctorId: true, patientId: true } as const;
const followUpSelect = { id: true, status: true, startsAt: true, cancelReason: true, createdAt: true } as const;
const querySelect = { id: true, status: true, message: true, reply: true, createdAt: true, repliedAt: true, resolvedAt: true } as const;

/** The state for the visit `rootId`, read from the database (inside a transaction when `db` is one). */
export async function loadFollowUpState(db: Db | Tx, rootId: string, now: Date) {
    const root = await db.consultation.findUnique({ where: { id: rootId }, select: rootSelect });
    if (!root) return null;
    const [followUps, query] = await Promise.all([
        db.consultation.findMany({ where: { followUpOfId: rootId }, select: followUpSelect }),
        db.consultQuery.findUnique({ where: { consultationId: rootId }, select: querySelect }),
    ]);
    return { root, state: followUpState(root, followUps, query, now) };
}

/**
 * What the booking page shows about the free follow-up, on the original visit and on each of its
 * follow-ups (the missed one shows the rebook, then the query). Only for the booker: the family
 * member sees the visit, while booking and queries stay with whoever paid.
 */
export async function freeFollowUpView(c: { id: string; status: string; followUpOfId: string | null }, db: Db = prisma, now = new Date()) {
    // Only a completed visit or a follow-up of one has anything to show; skip the reads otherwise.
    if (!c.followUpOfId && c.status !== 'COMPLETED') return null;
    const loaded = await loadFollowUpState(db, c.followUpOfId ?? c.id, now);
    if (!loaded?.state) return null;
    const s = loaded.state;
    const base = { visitId: loaded.root.id, doctorId: loaded.root.doctorId, patientId: loaded.root.patientId };
    if (s.state === 'AVAILABLE') return { ...base, state: s.state, kind: s.kind, until: s.until, untilAt: s.untilAt, doctorMissedAt: s.doctorMissedAt };
    if (s.state === 'QUERY') {
        const q = s.query;
        return {
            ...base, state: s.state, reason: s.reason, canRaiseQuery: !q,
            query: q && { status: q.status, message: q.message, reply: q.reply, createdAt: q.createdAt, repliedAt: q.repliedAt, resolvedAt: q.resolvedAt },
        };
    }
    return { ...base, ...s };
}

/**
 * Booking side, called inside the booking transaction before the consultation is made. Locks the
 * original visit's row so two attempts can never both take the one free visit, then re-checks.
 * Returns the latest start the follow-up may have.
 */
export async function claimFreeFollowUp(
    tx: Tx,
    input: { userId: string; patientId: string; rootId: string; doctorId: string; startsAt: Date },
    now: Date,
): Promise<Date> {
    await tx.$queryRaw`SELECT id FROM "Consultation" WHERE id = ${input.rootId} FOR UPDATE`;
    const loaded = await loadFollowUpState(tx, input.rootId, now);
    if (!loaded || loaded.root.userId !== input.userId) throw new DoctorError(404, 'Not found');
    const { root, state } = loaded;
    if (root.doctorId !== input.doctorId) throw new DoctorError(400, 'A free follow-up is with the same doctor');
    if (root.patientId !== input.patientId) throw new DoctorError(400, 'A free follow-up is for the same person as the visit');
    if (!state) throw new DoctorError(409, 'This visit has no free follow-up');
    if (state.state === 'BOOKED') throw new DoctorError(409, 'Your free follow-up is already booked');
    if (state.state === 'USED') throw new DoctorError(409, 'The free follow-up for this visit has been used');
    if (state.state === 'EXPIRED') throw new DoctorError(409, 'The free follow-up for this visit has ended');
    if (state.state === 'QUERY') throw new DoctorError(409, 'No more free follow-ups for this visit. You can raise a query from the booking page');
    if (input.startsAt >= state.untilAt) throw new DoctorError(400, `Pick a time on or before ${state.until} for your free follow-up`);
    return state.untilAt;
}

// ── Queries ─────────────────────────────────────────────

/** Trims a typed message; refuses control characters other than line breaks. */
function cleanText(raw: string, min: number, max: number, label: string) {
    const text = raw.replace(/\r\n/g, '\n').trim();
    if (text.length < min) throw new DoctorError(400, `${label} must be at least ${min} characters`);
    if (text.length > max) throw new DoctorError(400, `${label} must be at most ${max} characters`);
    if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)) throw new DoctorError(400, `${label} must be plain text`);
    return text;
}

/** The booker raises their query, from the visit's page or a follow-up's. Once per visit. */
export async function raiseFollowUpQuery(userId: string, consultationId: string, rawMessage: string, deps: { db?: PrismaClient; now?: Date } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const message = cleanText(rawMessage, QUERY_MIN, QUERY_MAX, 'Your message');
    const c = await db.consultation.findFirst({ where: { id: consultationId, userId }, select: { id: true, followUpOfId: true } });
    if (!c) throw new DoctorError(404, 'Not found');
    const rootId = c.followUpOfId ?? c.id;
    const created = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Consultation" WHERE id = ${rootId} FOR UPDATE`;
        const loaded = await loadFollowUpState(tx, rootId, now);
        if (loaded?.state?.state !== 'QUERY') throw new DoctorError(409, 'A query opens if the doctor misses your free follow-up and its rebook');
        if (loaded.state.query) return null;
        return tx.consultQuery.create({ data: { consultationId: rootId, userId, message }, select: { id: true } });
    });
    if (created) logAlert('consult_follow_up_query', { queryId: created.id, consultationId: rootId });
    return freeFollowUpView({ id: rootId, status: 'COMPLETED', followUpOfId: null }, db, now);
}

const staffSelect = {
    ...querySelect, repliedById: true,
    consultation: {
        select: {
            id: true, startsAt: true,
            doctor: { select: { id: true, displayName: true } },
            patient: { select: { name: true } },
            user: { select: { name: true, mobile: true } },
            followUps: { select: { id: true, status: true, startsAt: true, cancelReason: true }, orderBy: { startsAt: 'asc' } },
        },
    },
} satisfies Prisma.ConsultQuerySelect;
type StaffRow = Prisma.ConsultQueryGetPayload<{ select: typeof staffSelect }>;

/** Logistics for staff: who, which doctor, when, and the follow-ups the doctor missed. Never clinical notes. */
function staffView(q: StaffRow) {
    const c = q.consultation;
    return {
        id: q.id, status: q.status, message: q.message, reply: q.reply, createdAt: q.createdAt, repliedAt: q.repliedAt, resolvedAt: q.resolvedAt,
        visit: { consultationId: c.id, startsAt: c.startsAt },
        doctor: { id: c.doctor.id, name: c.doctor.displayName },
        patientName: c.patient.name,
        booker: { name: c.user.name, mobile: c.user.mobile },
        followUps: c.followUps.map((f) => ({ consultationId: f.id, status: f.status, startsAt: f.startsAt, doctorMissed: doctorMissed(f) })),
    };
}

export const QUERY_PAGE = 50;

/** Staff list, oldest open first (they are waiting longest); resolved ones newest first. */
export async function listFollowUpQueries(status: ConsultQueryStatus, db: PrismaClient = prisma) {
    const rows = await db.consultQuery.findMany({
        where: { status },
        select: staffSelect,
        orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
        take: QUERY_PAGE,
    });
    return { items: rows.map(staffView), openCount: await db.consultQuery.count({ where: { status: 'OPEN' } }) };
}

/** Staff reply (shown to the booker on the booking page) and, optionally, resolve. */
export async function replyToFollowUpQuery(queryId: string, staffId: string, input: { reply?: string; resolve?: boolean }, db: PrismaClient = prisma, now = new Date()) {
    const reply = input.reply === undefined || input.reply.trim() === '' ? null : cleanText(input.reply, 1, REPLY_MAX, 'Reply');
    if (!reply && !input.resolve) throw new DoctorError(400, 'Write a reply or resolve the query');
    const q = await db.consultQuery.findUnique({ where: { id: queryId }, select: { id: true, status: true } });
    if (!q) throw new DoctorError(404, 'Not found');
    if (q.status === 'RESOLVED' && reply) throw new DoctorError(409, 'This query is resolved');
    const updated = await db.consultQuery.update({
        where: { id: queryId },
        data: {
            ...(reply ? { reply, repliedById: staffId, repliedAt: now } : {}),
            ...(input.resolve && q.status !== 'RESOLVED' ? { status: 'RESOLVED', resolvedAt: now } : {}),
        },
        select: staffSelect,
    });
    return staffView(updated);
}
