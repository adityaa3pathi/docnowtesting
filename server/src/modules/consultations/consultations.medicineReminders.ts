/**
 * P12 S2: medicine and refill reminders. The patient (the booker, or a family member who accepted
 * the booking) opts in per prescription. Each medicine with dose times and a number of days gets a
 * course: its doses run from the first dose time after the prescription was issued, for
 * days x times-a-day doses. A corrected prescription keeps the first version's issue time, so a
 * correction never restarts a course. A push goes out at each dose time (all medicines due then in one push),
 * and a refill reminder two days before the last dose of a course of 7 days or more.
 *
 * Dose times are the person's own (defaults 08:00, 14:00, 21:00 IST), each kept inside its band so
 * nothing is sent between 23:00 and 05:00. Every reminder is claimed in the ConsultationNotification
 * outbox before sending, so a restart never sends one twice. The schedule is worked out from the
 * current prescription each run, so a corrected prescription is followed.
 *
 * Dose reminders are push only (three WhatsApp messages a day would be noise and cost). The refill
 * reminder also goes by WhatsApp when CONSULT_WA_TEMPLATE_REFILL_DUE is set.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db';
import { logger } from '../../utils/logger';
import type { MessageScope } from '../../services/featureFlags';
import { sendTemplateViaWhatsApp, type WappieTemplateComponent } from '../../services/wappieWhatsApp';
import { deliverPush, pushDisabled, sendViaExpo, type ExpoSend } from '../../services/expoPush';
import { MAX_ATTEMPTS, claim } from './consultations.notifications';
import { accessFor, canSeeClinical, isSelf, resolveAccess } from './consultations.family';
import { DOSE_TIMES, medicineParts, type DoseTime, type StoredMedicine } from './consultations.medicine';
import { dayLabel, dayToDate, istDay } from './consultations.followUps';
import { doctorTitle } from './doctors.types';
import { DoctorError } from './doctors.status';

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;

export type Times = Record<DoseTime, string>;
/** Used until the person changes them. */
export const DEFAULT_TIMES: Times = { MORNING: '08:00', AFTERNOON: '14:00', NIGHT: '21:00' };
/** Each time stays inside its band, so the order holds and nothing goes out 23:00–05:00. */
export const TIME_BANDS: Record<DoseTime, { from: string; to: string }> = {
    MORNING: { from: '05:00', to: '11:00' },
    AFTERNOON: { from: '12:00', to: '17:00' },
    // 22:30 plus the 30-minute send window ends at 23:00.
    NIGHT: { from: '18:00', to: '22:30' },
};
/** A dose reminder still goes this long after its time (a slow worker run), never later. */
const DOSE_WINDOW_MS = 30 * 60_000;
/** The refill reminder: this many days before the last dose, only for courses this long or longer. */
export const REFILL_DAYS_BEFORE = 2;
export const REFILL_MIN_COURSE_DAYS = 7;
/** The refill reminder goes 10:00–20:00 IST on its day. */
const REFILL_FROM_HOUR = 10;
const REFILL_UNTIL_HOUR = 20;
/** Plans read per query by the reminder job. */
const PAGE = 200;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const addDays = (day: string, n: number) => new Date(dayToDate(day)!.getTime() + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((dayToDate(b)!.getTime() - dayToDate(a)!.getTime()) / DAY_MS);
/** IST wall-clock minutes after midnight of an instant. */
const istMinutes = (d: Date) => {
    const t = new Date(d.getTime() + IST_OFFSET_MS);
    return t.getUTCHours() * 60 + t.getUTCMinutes();
};
/** The instant of an IST wall-clock time on an IST day. */
export const istInstant = (day: string, minutes: number) => new Date(dayToDate(day)!.getTime() + minutes * 60_000 - IST_OFFSET_MS);

/** Checks one time against its band: HH:MM in 5-minute steps. Returns the error or null. */
export function timeError(slot: DoseTime, value: string): string | null {
    const label = slot.toLowerCase();
    if (!HHMM.test(value) || minutesOf(value) % 5 !== 0) return `Pick a ${label} time like 08:30`;
    const { from, to } = TIME_BANDS[slot];
    if (value < from || value > to) return `The ${label} time must be between ${from} and ${to}`;
    return null;
}

// ---------------------------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------------------------

/** One dose time on one IST day. */
export type Dose = { day: string; slot: DoseTime };
/** Orders doses: day first, then morning < afternoon < night. */
const ordinal = (d: Dose) => daysBetween('2000-01-01', d.day) * 3 + DOSE_TIMES.indexOf(d.slot);

export type Course = {
    slots: DoseTime[];
    days: number;
    first: Dose;
    last: Dose;
    /** The refill reminder's IST day, or null for a short course (or one that starts too late for it). */
    refillOn: string | null;
};

/** The medicine's dose times, in day order, or [] when it has none we know. */
const slotsOf = (m: StoredMedicine): DoseTime[] => DOSE_TIMES.filter((t) => m.doseTimes?.includes(t));

/**
 * A medicine's course: it starts at the first of its dose times whose whole band is still ahead when
 * the prescription was issued (a 07:00 prescription starts at the afternoon dose, since a morning
 * time may be as early as 05:00), so no person's times can put a dose before the prescription and
 * editing times never moves a course. It runs for days x times-a-day doses. Null when the medicine
 * has no dose times or no number of days (an old free-text prescription, or "only when needed").
 */
export function courseOf(m: StoredMedicine, issuedAt: Date): Course | null {
    const slots = slotsOf(m);
    const days = m.durationDays ?? 0;
    if (!slots.length || !Number.isInteger(days) || days < 1) return null;
    const issueDay = istDay(issuedAt);
    const issueMin = istMinutes(issuedAt);
    let startIdx = slots.findIndex((s) => minutesOf(TIME_BANDS[s].from) > issueMin);
    let startDay = issueDay;
    if (startIdx === -1) {
        startIdx = 0;
        startDay = addDays(issueDay, 1);
    }
    const at = (k: number): Dose => {
        const p = startIdx + k;
        return { day: addDays(startDay, Math.floor(p / slots.length)), slot: slots[p % slots.length]! };
    };
    const first = at(0);
    const last = at(days * slots.length - 1);
    const refill = addDays(last.day, -REFILL_DAYS_BEFORE);
    return { slots, days, first, last, refillOn: days >= REFILL_MIN_COURSE_DAYS && refill >= first.day ? refill : null };
}

/** Whether the course has a dose at this time on this day. */
export function hasDose(c: Course, d: Dose): boolean {
    return c.slots.includes(d.slot) && ordinal(d) >= ordinal(c.first) && ordinal(d) <= ordinal(c.last);
}

export type ScheduleItem = { index: number; title: string; dose: string; food: string; course: Course | null };

/** Every medicine on a prescription with its course (null when it can't be scheduled). */
export function scheduleOf(medicines: StoredMedicine[], issuedAt: Date): { items: ScheduleItem[]; endsOn: string | null } {
    const items = medicines.map((m, index) => {
        const p = medicineParts(m);
        return { index, title: p.title, dose: p.dose, food: p.food, course: courseOf(m, issuedAt) };
    });
    const ends = items.flatMap((i) => (i.course ? [i.course.last.day] : []));
    return { items, endsOn: ends.length ? ends.reduce((a, b) => (a > b ? a : b)) : null };
}

export type DueDose = { kind: string; day: string; slot: DoseTime; indexes: number[] };
export type DueRefill = { kind: string; day: string; lastDay: string; indexes: number[] };

/** Outbox kinds carry the person, so two people on one consultation never share a send-once row. */
export const doseKey = (d: Dose, userId: string) => `MED_${d.day}_${d.slot}_${userId}`;
export const refillKey = (day: string, userId: string) => `REFILL_${day}_${userId}`;

/** The dose reminder due now (every medicine with a dose at a time that just came), if any. */
export function dueDose(items: ScheduleItem[], times: Times, now: Date, userId: string): DueDose | null {
    const day = istDay(now);
    for (const slot of DOSE_TIMES) {
        const at = istInstant(day, minutesOf(times[slot])).getTime();
        if (now.getTime() < at || now.getTime() >= at + DOSE_WINDOW_MS) continue;
        const indexes = items.filter((i) => i.course && hasDose(i.course, { day, slot })).map((i) => i.index);
        if (indexes.length) return { kind: doseKey({ day, slot }, userId), day, slot, indexes };
    }
    return null;
}

/** The refill reminder due now (every medicine whose refill day is today), if any. */
export function dueRefill(items: ScheduleItem[], now: Date, userId: string): DueRefill | null {
    const day = istDay(now);
    const hour = Math.floor(istMinutes(now) / 60);
    if (hour < REFILL_FROM_HOUR || hour >= REFILL_UNTIL_HOUR) return null;
    const due = items.filter((i) => i.course?.refillOn === day);
    if (!due.length) return null;
    const lastDay = due.map((i) => i.course!.last.day).reduce((a, b) => (a < b ? a : b));
    return { kind: refillKey(day, userId), day, lastDay, indexes: due.map((i) => i.index) };
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

type PrefRow = { medicineRemindersOn: boolean; medicineMorning: string; medicineAfternoon: string; medicineNight: string } | null;

export const timesOf = (p: PrefRow): Times =>
    p ? { MORNING: p.medicineMorning, AFTERNOON: p.medicineAfternoon, NIGHT: p.medicineNight } : { ...DEFAULT_TIMES };

export type PreferencesView = { medicineRemindersOn: boolean; times: Times; defaults: Times; bands: typeof TIME_BANDS };
const prefView = (p: PrefRow): PreferencesView => ({
    medicineRemindersOn: p?.medicineRemindersOn ?? true, times: timesOf(p), defaults: DEFAULT_TIMES, bands: TIME_BANDS,
});

export const preferencesSchema = z.object({
    medicineRemindersOn: z.boolean().optional(),
    times: z.object({ MORNING: z.string().optional(), AFTERNOON: z.string().optional(), NIGHT: z.string().optional() }).strict().optional(),
}).strict();

const prefSelect = { medicineRemindersOn: true, medicineMorning: true, medicineAfternoon: true, medicineNight: true } as const;

export async function getPreferences(userId: string, db: PrismaClient = prisma): Promise<PreferencesView> {
    return prefView(await db.notificationPreference.findUnique({ where: { userId }, select: prefSelect }));
}

export async function savePreferences(userId: string, input: z.infer<typeof preferencesSchema>, db: PrismaClient = prisma): Promise<PreferencesView> {
    const data: { medicineRemindersOn?: boolean; medicineMorning?: string; medicineAfternoon?: string; medicineNight?: string } = {};
    if (input.medicineRemindersOn !== undefined) data.medicineRemindersOn = input.medicineRemindersOn;
    const column = { MORNING: 'medicineMorning', AFTERNOON: 'medicineAfternoon', NIGHT: 'medicineNight' } as const;
    for (const slot of DOSE_TIMES) {
        const v = input.times?.[slot]?.trim();
        if (v === undefined) continue;
        const err = timeError(slot, v);
        if (err) throw new DoctorError(400, err);
        data[column[slot]] = v;
    }
    const row = await db.notificationPreference.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
        select: prefSelect,
    });
    return prefView(row);
}

// ---------------------------------------------------------------------------------------------
// The opt-in per prescription
// ---------------------------------------------------------------------------------------------

export type ReminderMedicine = {
    index: number;
    title: string;
    dose: string;
    food: string;
    /** Null when the medicine has no dose times or number of days: nothing is reminded for it. */
    course: Course | null;
};

export type MedicineRemindersView = {
    enabled: boolean;
    /** The person's master switch (Profile › Notifications); off means nothing is sent anywhere. */
    medicineRemindersOn: boolean;
    times: Times;
    medicines: ReminderMedicine[];
    /** The IST day of the last dose, or null when no medicine can be scheduled. */
    endsOn: string | null;
    /** No dose left to remind (the course is over, or nothing can be scheduled). */
    ended: boolean;
    today: string;
    refill: { daysBefore: number; minCourseDays: number };
};

type RxVersion = { medicines: Prisma.JsonValue; issuedAt: Date; voidedAt: Date | null };
const versionSelect = { medicines: true, issuedAt: true, voidedAt: true } as const;

/**
 * The current version's medicines on the first version's clock (null without a current version).
 * `versions` must be in version order, first version first.
 */
export function scheduleOfVersions(versions: RxVersion[]) {
    const current = versions.find((v) => !v.voidedAt);
    if (!current) return null;
    return scheduleOf(current.medicines as StoredMedicine[], versions[0]!.issuedAt);
}

type RxDb = Pick<PrismaClient, 'prescription'>;
const versionsOf = (db: RxDb, consultationId: string) =>
    db.prescription.findMany({ where: { consultationId }, select: versionSelect, orderBy: { version: 'asc' } });

/** The prescription the reminders follow, for someone who may see it; 404 otherwise. */
async function reminderContext(db: PrismaClient, userId: string, consultationId: string) {
    const found = await resolveAccess(userId, consultationId, db);
    if (!found || !canSeeClinical(found.access)) throw new DoctorError(404, 'No prescription yet');
    const schedule = scheduleOfVersions(await versionsOf(db, consultationId));
    if (!schedule) throw new DoctorError(404, 'No prescription yet');
    return schedule;
}

/** Whether any dose is still to come at or after now (by the person's times). */
function anyDoseLeft(items: ScheduleItem[], times: Times, now: Date): boolean {
    const today = istDay(now);
    return items.some((i) => {
        const c = i.course;
        if (!c || c.last.day < today) return false;
        if (c.last.day > today) return true;
        return istInstant(today, minutesOf(times[c.last.slot])).getTime() + DOSE_WINDOW_MS > now.getTime();
    });
}

export async function getMedicineReminders(userId: string, consultationId: string, db: PrismaClient = prisma, now = new Date()): Promise<MedicineRemindersView> {
    const { items, endsOn } = await reminderContext(db, userId, consultationId);
    const [plan, prefs] = await Promise.all([
        db.medicineReminderPlan.findUnique({ where: { consultationId_userId: { consultationId, userId } }, select: { enabled: true } }),
        db.notificationPreference.findUnique({ where: { userId }, select: prefSelect }),
    ]);
    const view = prefView(prefs);
    return {
        enabled: !!plan?.enabled,
        medicineRemindersOn: view.medicineRemindersOn,
        times: view.times,
        medicines: items,
        endsOn,
        ended: !anyDoseLeft(items, view.times, now),
        today: istDay(now),
        refill: { daysBefore: REFILL_DAYS_BEFORE, minCourseDays: REFILL_MIN_COURSE_DAYS },
    };
}

export const reminderSwitchSchema = z.object({ enabled: z.boolean() }).strict();

export async function setMedicineReminders(userId: string, consultationId: string, enabled: boolean, db: PrismaClient = prisma, now = new Date()) {
    const view = await getMedicineReminders(userId, consultationId, db, now);
    if (enabled) {
        if (!view.endsOn) throw new DoctorError(409, 'None of these medicines has dose times and a number of days, so there is nothing to remind');
        if (view.ended) throw new DoctorError(409, 'This course of medicines has ended');
    }
    const endsOn = dayToDate(view.endsOn ?? view.today)!;
    await db.medicineReminderPlan.upsert({
        where: { consultationId_userId: { consultationId, userId } },
        create: { consultationId, userId, enabled, endsOn },
        update: { enabled, endsOn },
    });
    return { ...view, enabled };
}

/**
 * After a corrected prescription: move every plan's last day to the new course's. Runs inside the
 * correction's transaction, so the job never reads a plan that ends with the old course.
 */
export async function refreshPlanEnds(consultationId: string, db: RxDb & Pick<PrismaClient, 'medicineReminderPlan'>) {
    const versions = await versionsOf(db, consultationId);
    const schedule = scheduleOfVersions(versions);
    if (!schedule) return;
    const endsOn = schedule.endsOn ?? istDay(versions[0]!.issuedAt);
    await db.medicineReminderPlan.updateMany({ where: { consultationId }, data: { endsOn: dayToDate(endsOn)! } });
}

// ---------------------------------------------------------------------------------------------
// The reminder job
// ---------------------------------------------------------------------------------------------

const planSelect = {
    id: true, userId: true, endsOn: true,
    user: { select: { mobile: true, name: true, notificationPreference: { select: prefSelect } } },
    consultation: {
        select: {
            id: true, userId: true,
            patient: { select: { name: true, relation: true, phone: true, linkedUserId: true, linkDeclinedAt: true } },
            doctor: { select: { displayName: true } },
            prescriptions: { select: versionSelect, orderBy: { version: 'asc' } },
        },
    },
} satisfies Prisma.MedicineReminderPlanSelect;
type PlanRow = Prisma.MedicineReminderPlanGetPayload<{ select: typeof planSelect }>;
type Send = (mobile: string, template: string, language: string, components: WappieTemplateComponent[]) => Promise<{ id: string }>;

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "you" when the reminder is for the person getting it; otherwise the patient's first name. */
const forSelf = (p: PlanRow) => p.userId !== p.consultation.userId || isSelf(p.consultation.patient.relation);

/**
 * The dose push. Lock screens show it, so it names neither the medicines nor what they treat;
 * the app shows which ones.
 */
export function dosePush(p: PlanRow, due: DueDose) {
    const c = p.consultation;
    const self = forSelf(p);
    const n = due.indexes.length;
    const what = n === 1 ? 'medicine' : 'medicines';
    return {
        title: self ? `Time for your ${due.slot.toLowerCase()} ${what}` : `Time for ${firstName(c.patient.name)}'s ${due.slot.toLowerCase()} ${what}`,
        body: `${plural(n, 'medicine', 'medicines')} from ${doctorTitle(c.doctor.displayName)}'s prescription. Tap to see which.`,
        data: { url: `docnow://consult/medicines/${c.id}`, channelId: 'reminders' as const, kind: 'MEDICINE_DUE', consultationId: c.id },
        channelId: 'reminders' as const,
        sound: 'default',
        priority: 'high' as const,
        // A dose reminder that arrives hours late does more harm than good.
        ttl: DOSE_WINDOW_MS / 1000,
    };
}

export function refillPush(p: PlanRow, due: DueRefill) {
    const c = p.consultation;
    const self = forSelf(p);
    const n = due.indexes.length;
    return {
        title: self ? 'Your medicines run out soon' : `${firstName(c.patient.name)}'s medicines run out soon`,
        body: `${plural(n, 'medicine', 'medicines')} from ${doctorTitle(c.doctor.displayName)}'s prescription ${n === 1 ? 'ends' : 'end'} on ${dayLabel(due.lastDay)}. Check with the doctor before you refill.`,
        data: { url: `docnow://consult/medicines/${c.id}`, channelId: 'reminders' as const, kind: 'REFILL_DUE', consultationId: c.id },
        channelId: 'reminders' as const,
        sound: 'default',
        priority: 'normal' as const,
        ttl: 12 * 3600,
    };
}

/** WhatsApp body {{1}} recipient's name, {{2}} doctor, {{3}} for whom, {{4}} last day; link button {{1}} = path. */
export function refillWhatsApp(p: PlanRow, due: DueRefill): { body: string[]; path: string } {
    const c = p.consultation;
    return {
        body: [p.user.name?.trim() || c.patient.name, doctorTitle(c.doctor.displayName), forSelf(p) ? 'you' : firstName(c.patient.name), dayLabel(due.lastDay)],
        path: `consult/booking/${c.id}?medicines=1`,
    };
}

/** `scope`: consult flag off, only testers are messaged (featureFlags.consultMessageScope). */
type Deps = { db?: PrismaClient; now?: Date; send?: Send; pushSend?: ExpoSend; template?: string | null; pageSize?: number; scope?: MessageScope };

/**
 * Sends the medicine and refill reminders that are due. Each (consultation, reminder, person,
 * channel) is claimed first; a failure is retried on the next run while the reminder is still due.
 */
export async function sendDueMedicineReminders(deps: Deps = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const template = deps.template === undefined ? process.env.CONSULT_WA_TEMPLATE_REFILL_DUE || null : deps.template;
    const send: Send = deps.send ?? sendTemplateViaWhatsApp;
    const pushOn = !!deps.pushSend || !pushDisabled();
    const pushSend = deps.pushSend ?? sendViaExpo;
    if (!template && !pushOn) return { sent: 0, failed: 0 };

    /** One plan's due reminders; throws only on database trouble (a failed send is recorded). */
    async function remindPlan(p: PlanRow): Promise<{ sent: number; failed: number }> {
        const none = { sent: 0, failed: 0 };
        if (p.user.notificationPreference?.medicineRemindersOn === false) return none;
        const schedule = scheduleOfVersions(p.consultation.prescriptions);
        if (!schedule) return none;
        // A family member's access can end (the link was declined or moved); reminders end with it.
        const access = accessFor(p.consultation, p.userId, p.userId === p.consultation.userId ? null : p.user.mobile);
        if (!access || !canSeeClinical(access)) return none;
        const times = timesOf(p.user.notificationPreference);
        const dose = dueDose(schedule.items, times, now, p.userId);
        const refill = dueRefill(schedule.items, now, p.userId);
        if (!dose && !refill) return none;

        const recipient = access.kind === 'booker' ? 'patient' : 'family';
        const outbox = await db.consultationNotification.findMany({
            where: { consultationId: p.consultation.id, recipient, kind: { in: [dose?.kind, refill?.kind].filter((k): k is string => !!k) } },
            select: { kind: true, channel: true, status: true, attempts: true },
        });
        // Sent, being sent, or out of retries: nothing more to do on that channel.
        const done = new Set(outbox.filter((n) => n.status !== 'FAILED' || n.attempts >= MAX_ATTEMPTS).map((n) => `${n.kind}|${n.channel}`));
        const open = (kind: string, channel: 'whatsapp' | 'push') => !done.has(`${kind}|${channel}`);

        let tokens: string[] | null = null;
        const pushTokens = async () => (tokens ??= (await db.pushToken.findMany({ where: { userId: p.userId }, select: { token: true } })).map((t) => t.token));

        const jobs: { kind: string; channel: 'whatsapp' | 'push'; deliver: () => Promise<string> }[] = [];
        for (const due of [dose, refill]) {
            if (!due || !pushOn || !open(due.kind, 'push')) continue;
            const t = await pushTokens();
            // No phone registered: nothing is claimed, so it still goes if one registers in time.
            if (!t.length) continue;
            const message = 'slot' in due ? dosePush(p, due) : refillPush(p, due);
            jobs.push({ kind: due.kind, channel: 'push', deliver: async () => (await deliverPush(db, t, message, pushSend)).ticketIds.join(',').slice(0, 500) });
        }
        if (refill && template && open(refill.kind, 'whatsapp')) {
            jobs.push({
                kind: refill.kind,
                channel: 'whatsapp',
                deliver: async () => {
                    const { body, path } = refillWhatsApp(p, refill);
                    const res = await send(p.user.mobile, template, process.env.CONSULT_WA_LANGUAGE || 'en', [
                        { type: 'body', parameters: body.map((text) => ({ type: 'text', text })) },
                        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: path }] },
                    ]);
                    return res.id;
                },
            });
        }
        const out = { sent: 0, failed: 0 };
        for (const { kind, channel, deliver } of jobs) {
            if (!(await claim(db, p.consultation.id, kind, recipient, channel))) continue;
            const where = { consultationId_kind_recipient_channel: { consultationId: p.consultation.id, kind, recipient, channel } };
            try {
                const providerId = await deliver();
                await db.consultationNotification.update({ where, data: { status: 'SENT', providerId, lastError: null } });
                out.sent++;
            } catch (e: unknown) {
                out.failed++;
                const error = e instanceof Error ? e.message : String(e);
                logger.warn({ consultationId: p.consultation.id, kind, channel, error }, 'consult_medicine_reminder_failed');
                await db.consultationNotification.update({ where, data: { status: 'FAILED', lastError: error.slice(0, 500) } });
            }
        }
        return out;
    }

    const page = deps.pageSize ?? PAGE;
    const today = dayToDate(istDay(now))!;
    let sent = 0;
    let failed = 0;
    for (let cursor: string | undefined; ;) {
        const plans = await db.medicineReminderPlan.findMany({
            where: { enabled: true, endsOn: { gte: today }, ...(deps.scope ? { userId: { in: [...deps.scope.userIds] }, consultation: deps.scope.where } : {}) },
            select: planSelect,
            orderBy: { id: 'asc' },
            take: page,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        if (!plans.length) break;
        cursor = plans[plans.length - 1]!.id;

        for (const p of plans) {
            try {
                const r = await remindPlan(p);
                sent += r.sent;
                failed += r.failed;
            } catch (e: unknown) {
                // One plan's database trouble must not cost everyone else their dose time.
                failed++;
                logger.warn({ consultationId: p.consultation.id, planId: p.id, error: e instanceof Error ? e.message : String(e) }, 'consult_medicine_plan_failed');
            }
        }
        if (plans.length < page) break;
    }
    return { sent, failed };
}
