/**
 * Lab slot times for customer messages. Slots reach the Booking row in several shapes: Healthians
 * "07:30 AM - 08:30 AM" or "11:00:00 – 12:00:00", a bare "08:00:00", a manager's free-text label,
 * sometimes a bare slot id or "Camp".
 *
 * Only certain readings are changed, because a wrong half of the day is worse than a 24-hour clock:
 * - times that carry AM/PM are tidied ("07:30 AM" → "7:30 AM");
 * - bare times are read as 24-hour only when the text is plainly 24-hour (a time with seconds, or an
 *   hour of 0 or 13-23) and no time in it carries AM/PM; "11:00:00 – 12:00:00" → "11:00 AM – 12:00 PM";
 * - bare times otherwise stay as written ("1:00 - 2:00 PM"'s start, a manager's "04:00 - 05:00");
 * - if any time is followed by something other than the end, a dash or to/till/until/and
 *   ("12:00 noon", "08:00 hrs", "08:00:00Z", "11:00:00 – 12:00:00 IST"), the whole text is left as written.
 */
const CLOCK = /(?<![\w:.])(\d{1,2}):(\d{2})(:\d{2})?(?:\s*([AaPp])\.?\s*[Mm]\b\.?)?/g;
/** What may follow a time we rewrite: the end, a dash, or a range word. Anything else leaves the whole text as written. */
const CLEAN_AFTER = /^(?![\d:]|\.\d|[A-Za-z])(?:\s*$|\s*[-–—~,/.();]|\s+(?:to|till|until|and)\b)/i;

const isHour = (h: number, m: number) => h <= 23 && m <= 59;

export function formatSlotTime(raw: string | null | undefined): string {
    const text = (raw ?? '').trim();
    if (!text || /^\d+$/.test(text)) return ''; // a bare slot id says nothing to a person

    const times = [...text.matchAll(CLOCK)];
    // All or nothing: one time we can't read cleanly ("08:00 hrs", "12:00:00 IST", "08:00:00Z") and
    // the text goes out exactly as written, so a range never ends up in two styles.
    if (times.some((t) => !CLEAN_AFTER.test(text.slice((t.index ?? 0) + t[0].length)))) return text;
    // Also as written: a time that is not a real clock time ("25:00", "13:00 PM"), a dotted time
    // ("7.30") we would skip, or a mix of AM/PM and bare times ("07:30 AM - 14:00").
    const unreadable = (t: RegExpMatchArray) => {
        const h = Number(t[1]);
        return !isHour(h, Number(t[2])) || (Boolean(t[4]) && (h < 1 || h > 12));
    };
    if (times.some(unreadable) || /(?<![\d.])\d{1,2}\.\d{2}(?![\d.])/.test(text)) return text;
    const anySuffix = times.some((t) => t[4]);
    if (anySuffix && times.some((t) => !t[4])) return text;

    const plainly24h = !anySuffix && times.some((t) => {
        const h = Number(t[1]);
        return isHour(h, Number(t[2])) && (Boolean(t[3]) || h === 0 || h >= 13);
    });

    return text.replace(CLOCK, (whole, hh: string, mm: string, _sec: string | undefined, ap: string | undefined) => {
        const h = Number(hh);
        if (!isHour(h, Number(mm))) return whole;
        if (ap) {
            if (h < 1 || h > 12) return whole;
            return `${h}:${mm} ${ap.toLowerCase() === 'a' ? 'AM' : 'PM'}`;
        }
        if (!plainly24h) return whole;
        return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h >= 12 ? 'PM' : 'AM'}`;
    });
}
