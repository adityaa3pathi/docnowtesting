/**
 * Lab slot times for customer messages. Slots reach the Booking row in several shapes: Healthians
 * "07:30 AM - 08:30 AM" or "11:00:00 – 12:00:00", a bare "08:00:00", a manager's free-text label,
 * sometimes a bare slot id or "Camp".
 *
 * A wrong half of the day is worse than a 24-hour clock, so the text is rewritten only when the WHOLE
 * of it is one time, or one range "time <dash or 'to'> time", and it can be read for certain:
 * - both ends carry AM/PM (hours 1-12): tidied, "07:30 AM - 08:30 AM" → "7:30 AM - 8:30 AM";
 * - no end carries AM/PM and the text is plainly 24-hour (seconds, or an hour of 0 or 13-23):
 *   "11:00:00 – 12:00:00" → "11:00 AM – 12:00 PM", "18:00 to 19:00" → "6:00 PM to 7:00 PM".
 * Anything else ("1:00 - 2:00 PM", a manager's "04:00 - 05:00", "Slot: 18:00", "12:00 noon",
 * "18:00 (+05:30)", "25:00") goes out exactly as written. A bare slot id gives "".
 */
const TIME = String.raw`(\d{1,2}):(\d{2})(:\d{2})?(?:\s*([AaPp])\.?\s*[Mm]\.?)?`;
const SLOT = new RegExp(String.raw`^${TIME}(?:(\s*[-–—]\s*|\s+to\s+)${TIME})?$`, 'i');

type Clock = { h: number; m: string; sec: boolean; ap: 'AM' | 'PM' | null };

const clock = (hh: string, mm: string, sec: string | undefined, ap: string | undefined): Clock | null => {
    const h = Number(hh);
    if (h > 23 || Number(mm) > 59 || (sec !== undefined && Number(sec.slice(1)) > 59)) return null;
    const half = ap ? (ap.toLowerCase() === 'a' ? 'AM' : 'PM') : null;
    if (half && (h < 1 || h > 12)) return null;
    return { h, m: mm, sec: Boolean(sec), ap: half };
};

const show = (c: Clock) => (c.ap ? `${c.h}:${c.m} ${c.ap}` : `${c.h % 12 === 0 ? 12 : c.h % 12}:${c.m} ${c.h >= 12 ? 'PM' : 'AM'}`);

export function formatSlotTime(raw: string | null | undefined): string {
    const text = (raw ?? '').trim();
    if (!text || /^\d+$/.test(text)) return ''; // a bare slot id says nothing to a person

    const m = SLOT.exec(text);
    if (!m) return text;
    const a = clock(m[1]!, m[2]!, m[3], m[4]);
    const b = m[5] !== undefined ? clock(m[6]!, m[7]!, m[8], m[9]) : undefined;
    if (!a || b === null) return text;
    const ends = b ? [a, b] : [a];

    const suffixed = ends.filter((c) => c.ap).length;
    if (suffixed !== 0 && suffixed !== ends.length) return text; // "1:00 - 2:00 PM": which half is 1:00?
    if (suffixed === 0 && !ends.some((c) => c.sec || c.h === 0 || c.h >= 13)) return text; // "04:00 - 05:00" could be evening

    return b ? `${show(a)}${m[5]}${show(b)}` : show(a);
}
