/**
 * P12 S2 medicine reminders: the server's view of one prescription's reminder schedule, and how
 * it reads. Times are IST wall-clock "HH:MM"; days are IST calendar days (YYYY-MM-DD).
 */
import { formatFollowUpDay } from './followUp';

export type DoseSlot = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export const DOSE_SLOTS: DoseSlot[] = ['MORNING', 'AFTERNOON', 'NIGHT'];
export type ReminderTimes = Record<DoseSlot, string>;

export type ReminderCourse = {
    slots: DoseSlot[];
    days: number;
    first: { day: string; slot: DoseSlot };
    last: { day: string; slot: DoseSlot };
    refillOn: string | null;
};

export type ReminderMedicine = { index: number; title: string; dose: string; food: string; course: ReminderCourse | null };

export type MedicineReminders = {
    enabled: boolean;
    medicineRemindersOn: boolean;
    times: ReminderTimes;
    medicines: ReminderMedicine[];
    endsOn: string | null;
    ended: boolean;
    today: string;
    refill: { daysBefore: number; minCourseDays: number };
};

export type NotificationPreferences = {
    medicineRemindersOn: boolean;
    times: ReminderTimes;
    defaults: ReminderTimes;
    bands: Record<DoseSlot, { from: string; to: string }>;
};

const SLOT_WORD: Record<DoseSlot, string> = { MORNING: 'morning', AFTERNOON: 'afternoon', NIGHT: 'night' };
export const slotWord = (s: DoseSlot) => SLOT_WORD[s];

/** "21:00" → "9:00 PM", "08:30" → "8:30 AM". */
export function clockLabel(hhmm: string): string {
    const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
    if (!m) return hhmm;
    const h = Number(m[1]);
    return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Morning and night (8:00 AM, 9:00 PM)". */
export function slotsLine(slots: DoseSlot[], times: ReminderTimes): string {
    if (!slots.length) return '';
    const words = slots.map(slotWord);
    const joined = words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
    return `${joined[0]!.toUpperCase()}${joined.slice(1)} (${slots.map((s) => clockLabel(times[s])).join(', ')})`;
}

/** Short day without the year: "Sat, 5 Dec". */
const shortDay = (day: string) => formatFollowUpDay(day).replace(/ \d{4}$/, '');

/** "Night of Sat, 5 Dec to morning of Thu, 10 Dec" (or one dose: "Night of Sat, 5 Dec"). */
export function courseLine(c: ReminderCourse): string {
    const from = `${slotWord(c.first.slot)} of ${shortDay(c.first.day)}`;
    const same = c.first.day === c.last.day && c.first.slot === c.last.slot;
    const text = same ? from : `${from} to ${slotWord(c.last.slot)} of ${shortDay(c.last.day)}`;
    return `${text[0]!.toUpperCase()}${text.slice(1)}`;
}

/** Why a medicine gets no reminders. */
export const UNSCHEDULED = 'No reminders: the prescription has no dose times or number of days for it.';

/** The status line under the switch. */
export function remindersStatus(r: MedicineReminders): string {
    if (!r.endsOn) return 'None of these medicines has dose times and a number of days, so there is nothing to remind.';
    if (r.ended) return 'This course of medicines has ended.';
    if (!r.enabled) return `Get a reminder at each dose time until ${shortDay(r.endsOn)}.`;
    if (!r.medicineRemindersOn) return 'Medicine reminders are turned off in your notification settings, so none will come.';
    const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
    return `On until ${shortDay(r.endsOn)}. You get a reminder at each dose time, and one ${days(r.refill.daysBefore)} before a course of ${days(r.refill.minCourseDays)} or more runs out.`;
}
