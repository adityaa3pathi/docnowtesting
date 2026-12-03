/**
 * P12 S1: follow-ups. The doctor sets a follow-up day and a short note on the consultation notes;
 * the patient sees "Book follow-up" with the same doctor on the booking, and gets one WhatsApp and
 * one push the day before (claimed in the ConsultationNotification outbox, so a restart never sends
 * twice). Nothing is sent once a later visit with the same doctor for the same person is booked.
 *
 * A follow-up day is an IST calendar day stored as a Postgres DATE (midnight UTC of that day).
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../db';
import { logger } from '../../utils/logger';
import type { MessageScope } from '../../services/featureFlags';
import { sendTemplateViaWhatsApp, type WappieTemplateComponent } from '../../services/wappieWhatsApp';
import { deliverPush, pushDisabled, sendViaExpo, type ExpoSend } from '../../services/expoPush';
import { MAX_ATTEMPTS, claim } from './consultations.notifications';
import { isSelf } from './consultations.family';
import { doctorTitle } from './doctors.types';
import { DoctorError } from './doctors.status';

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
/** Furthest a follow-up can be set, counted from the visit day. */
export const MAX_FOLLOW_UP_DAYS = 365;
/** The reminder goes from 10:00 IST the day before until 20:00 IST on the day, never 21:00–08:00. */
const SEND_FROM_HOUR = 10;
const SEND_UNTIL_HOUR = 20;
const QUIET_FROM_HOUR = 21;
const QUIET_UNTIL_HOUR = 8;
/** Visits that count as the follow-up being booked (a hold that may still be paid counts too). */
const BOOKED_STATUSES = ['PENDING_PAYMENT', 'CONFIRMED', 'WAITING', 'IN_PROGRESS', 'COMPLETED'] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Notes read per query by the reminder job. */
const PAGE = 200;

/** The IST calendar day of an instant, as YYYY-MM-DD. */
export function istDay(d: Date): string {
    return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD string as the Date Prisma stores in a DATE column; null when it is not a real day. */
export function dayToDate(day: string): Date | null {
    if (!DAY.test(day)) return null;
    const d = new Date(`${day}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day ? null : d;
}

const addDays = (day: string, n: number) => new Date(dayToDate(day)!.getTime() + n * DAY_MS).toISOString().slice(0, 10);

/**
 * The days a follow-up may be set on: from the day after the visit (and never today or earlier)
 * until a year after the visit.
 */
export function followUpRange(startsAt: Date, now: Date): { min: string; max: string } {
    const visit = istDay(startsAt);
    const today = istDay(now);
    return { min: addDays(visit > today ? visit : today, 1), max: addDays(visit, MAX_FOLLOW_UP_DAYS) };
}

/** Checks a follow-up day the doctor picked; throws a 400 the form shows. */
export function checkFollowUpDay(day: string, startsAt: Date, now: Date): Date {
    const date = dayToDate(day);
    if (!date) throw new DoctorError(400, 'Pick a real date for the follow-up');
    const { min, max } = followUpRange(startsAt, now);
    if (day < min) throw new DoctorError(400, 'The follow-up must be after today');
    if (day > max) throw new DoctorError(400, 'The follow-up can be at most a year after the visit');
    return date;
}

const istHourOf = (t: number) => new Date(t + IST_OFFSET_MS).getUTCHours();

/** Whether the day-before reminder for a follow-up on `day` may go out at `now`. */
export function followUpReminderDue(day: string, now: Date): boolean {
    const date = dayToDate(day);
    if (!date) return false;
    // IST hour h on day D is UTC midnight of D + h hours - 5:30.
    const from = date.getTime() - DAY_MS + SEND_FROM_HOUR * 3_600_000 - IST_OFFSET_MS;
    const until = date.getTime() + SEND_UNTIL_HOUR * 3_600_000 - IST_OFFSET_MS;
    const t = now.getTime();
    if (t < from || t >= until) return false;
    const hour = istHourOf(t);
    return !(hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR);
}

/** One outbox key per follow-up day, so a moved follow-up is reminded again. */
export const followUpKey = (day: string) => `FOLLOW_UP_DUE_${day}`;

type BookedDb = Pick<PrismaClient, 'consultation'>;

/** The next visit with the same doctor for the same person after this one, if one is booked. */
export async function bookedFollowUp(db: BookedDb, c: { id: string; doctorId: string; patientId: string; startsAt: Date }, now = new Date()) {
    return db.consultation.findFirst({
        where: {
            id: { not: c.id }, doctorId: c.doctorId, patientId: c.patientId, startsAt: { gt: c.startsAt },
            status: { in: [...BOOKED_STATUSES] },
            // A hold counts only while it can still be paid.
            OR: [{ status: { not: 'PENDING_PAYMENT' } }, { holdExpiresAt: { gt: now } }],
        },
        orderBy: { startsAt: 'asc' },
        select: { id: true, startsAt: true },
    });
}

export type FollowUpView = {
    /** YYYY-MM-DD (IST), or null on an old note that only says "in N days". */
    on: string | null;
    days: number | null;
    note: string | null;
    /** The next visit with this doctor for this person, once booked. */
    booked: { consultationId: string; startsAt: Date } | null;
};

/** The follow-up the doctor asked for on a completed visit, for the booking page; null when none. */
export async function followUpView(
    c: { id: string; status: string; doctorId: string; patientId: string; startsAt: Date; note: { followUpOn: Date | null; followUpNote: string | null; followUpDays: number | null } | null },
    db: BookedDb = prisma,
    now = new Date(),
): Promise<FollowUpView | null> {
    const n = c.note;
    if (c.status !== 'COMPLETED' || !n || (!n.followUpOn && !n.followUpDays)) return null;
    const next = await bookedFollowUp(db, c, now);
    return {
        on: n.followUpOn ? n.followUpOn.toISOString().slice(0, 10) : null,
        days: n.followUpOn ? null : n.followUpDays,
        note: n.followUpNote,
        booked: next ? { consultationId: next.id, startsAt: next.startsAt } : null,
    };
}

// ---------------------------------------------------------------------------------------------
// The day-before reminder
// ---------------------------------------------------------------------------------------------

const select = {
    followUpOn: true, followUpNote: true,
    consultation: {
        select: {
            id: true, status: true, startsAt: true, doctorId: true, patientId: true, userId: true,
            user: { select: { mobile: true, name: true } },
            doctor: { select: { displayName: true } },
            patient: { select: { name: true, relation: true } },
        },
    },
} satisfies Prisma.ConsultationNoteSelect;
type Row = Prisma.ConsultationNoteGetPayload<{ select: typeof select }>;
type Send = (mobile: string, template: string, language: string, components: WappieTemplateComponent[]) => Promise<{ id: string }>;

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const dayFormat = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
/** "Thu, 10 Dec". Built from parts: ICU versions differ on the commas in en-IN. */
export function dayLabel(day: string): string {
    const parts = dayFormat.formatToParts(dayToDate(day)!);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('weekday')}, ${part('day')} ${part('month')}`;
}

/** WhatsApp body {{1}} booker's name, {{2}} doctor, {{3}} for whom, {{4}} day; link button {{1}} = path. */
export function followUpWhatsApp(r: Row, day: string): { body: string[]; path: string } {
    const c = r.consultation;
    const forWhom = isSelf(c.patient.relation) ? 'you' : firstName(c.patient.name);
    return {
        body: [c.user.name?.trim() || c.patient.name, doctorTitle(c.doctor.displayName), forWhom, dayLabel(day)],
        path: `consult/booking/${c.id}?followup=1`,
    };
}

/**
 * The push to the booker. Generic enough for a lock screen; the note itself stays in the app.
 * It normally goes the day before, but a missed window (set late in the evening, a worker outage,
 * a retry) sends it on the day, so the wording follows the IST day it is sent on.
 */
export function followUpPush(r: Row, day: string, now = new Date()) {
    const c = r.consultation;
    const dr = doctorTitle(c.doctor.displayName);
    const self = isSelf(c.patient.relation);
    const when = day === istDay(now) ? 'today' : 'tomorrow';
    return {
        title: self ? `Your follow-up is due ${when}` : `${firstName(c.patient.name)}'s follow-up is due ${when}`,
        body: `${dr} asked to see ${self ? 'you' : firstName(c.patient.name)} again on ${dayLabel(day)}. Tap to book.`,
        data: { url: `docnow://consult/follow-up/${c.id}`, channelId: 'reminders' as const, kind: 'FOLLOW_UP_DUE', consultationId: c.id },
        channelId: 'reminders' as const,
        sound: 'default',
        priority: 'normal' as const,
        ttl: 12 * 3600,
    };
}

/** `scope`: consult flag off, only testers are messaged (featureFlags.consultMessageScope). */
type Deps = { db?: PrismaClient; now?: Date; send?: Send; pushSend?: ExpoSend; template?: string | null; pageSize?: number; scope?: MessageScope };

/**
 * Sends the follow-up reminders that are due: WhatsApp when its template is configured, push when
 * the booker has the app. Each (consultation, day, channel) is claimed first; a failure is retried
 * on the next run while the reminder is still due.
 */
export async function sendDueFollowUps(deps: Deps = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const template = deps.template === undefined ? process.env.CONSULT_WA_TEMPLATE_FOLLOW_UP_DUE || null : deps.template;
    const send: Send = deps.send ?? sendTemplateViaWhatsApp;
    const pushOn = !!deps.pushSend || !pushDisabled();
    const pushSend = deps.pushSend ?? sendViaExpo;
    if (!template && !pushOn) return { sent: 0, failed: 0 };

    const page = deps.pageSize ?? PAGE;
    const today = istDay(now);
    let sent = 0;
    let failed = 0;
    // Pages through every due note in a fixed order, so none is starved, and drops the ones whose
    // reminders are already out before any per-note query.
    for (let cursor: string | undefined; ;) {
        const rows = await db.consultationNote.findMany({
            where: { followUpOn: { gte: dayToDate(today)!, lte: dayToDate(addDays(today, 1))! }, consultation: { status: 'COMPLETED', ...(deps.scope ? { AND: [deps.scope.where] } : {}) } },
            select: { id: true, ...select },
            orderBy: { id: 'asc' },
            take: page,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        if (!rows.length) break;
        cursor = rows[rows.length - 1]!.id;
        const outbox = await db.consultationNotification.findMany({
            where: { consultationId: { in: rows.map((r) => r.consultation.id) }, kind: { startsWith: 'FOLLOW_UP_DUE_' }, recipient: 'patient' },
            select: { consultationId: true, kind: true, channel: true, status: true, attempts: true },
        });
        // Sent, being sent, or out of retries: nothing more to do on that channel.
        const done = new Set(outbox.filter((n) => n.status !== 'FAILED' || n.attempts >= MAX_ATTEMPTS).map((n) => `${n.consultationId}|${n.kind}|${n.channel}`));

        for (const r of rows) {
            const day = r.followUpOn!.toISOString().slice(0, 10);
            if (!followUpReminderDue(day, now)) continue;
            const c = r.consultation;
            const kind = followUpKey(day);
            const open = (channel: 'whatsapp' | 'push') => !done.has(`${c.id}|${kind}|${channel}`);
            const whatsapp = !!template && open('whatsapp');
            const push = pushOn && open('push');
            if (!whatsapp && !push) continue;
            if (await bookedFollowUp(db, c, now)) continue;

            const channels: { channel: 'whatsapp' | 'push'; deliver: () => Promise<string> }[] = [];
            if (whatsapp) {
                channels.push({
                    channel: 'whatsapp',
                    deliver: async () => {
                        const { body, path } = followUpWhatsApp(r, day);
                        const res = await send(c.user.mobile, template!, process.env.CONSULT_WA_LANGUAGE || 'en', [
                            { type: 'body', parameters: body.map((text) => ({ type: 'text', text })) },
                            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: path }] },
                        ]);
                        return res.id;
                    },
                });
            }
            if (push) {
                const tokens = (await db.pushToken.findMany({ where: { userId: c.userId }, select: { token: true } })).map((t) => t.token);
                // No phone registered: nothing is claimed, so it still goes if one registers in time.
                if (tokens.length) {
                    channels.push({
                        channel: 'push',
                        deliver: async () => (await deliverPush(db, tokens, followUpPush(r, day, now), pushSend)).ticketIds.join(',').slice(0, 500),
                    });
                }
            }
            for (const { channel, deliver } of channels) {
                if (!(await claim(db, c.id, kind, 'patient', channel))) continue;
                const where = { consultationId_kind_recipient_channel: { consultationId: c.id, kind, recipient: 'patient', channel } };
                try {
                    const providerId = await deliver();
                    await db.consultationNotification.update({ where, data: { status: 'SENT', providerId, lastError: null } });
                    sent++;
                } catch (e: unknown) {
                    failed++;
                    const error = e instanceof Error ? e.message : String(e);
                    logger.warn({ consultationId: c.id, kind, channel, error }, 'consult_follow_up_reminder_failed');
                    await db.consultationNotification.update({ where, data: { status: 'FAILED', lastError: error.slice(0, 500) } });
                }
            }
        }
        if (rows.length < page) break;
    }
    return { sent, failed };
}

/** A note as the clients get it: the follow-up day as YYYY-MM-DD (an IST calendar day), never an instant. */
export function noteOut<N extends { followUpOn: Date | null }>(note: N): Omit<N, 'followUpOn'> & { followUpOn: string | null } {
    return { ...note, followUpOn: note.followUpOn ? note.followUpOn.toISOString().slice(0, 10) : null };
}
