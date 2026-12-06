/**
 * Lab slot times for customer messages. Healthians slots reach the Booking row in several shapes:
 * "07:30 AM - 08:30 AM", "11:00:00 – 12:00:00", "08:00:00", sometimes a bare id or "Camp".
 * Every clock time becomes "7:30 AM" / "11:00 AM"; separators and other text are kept.
 */
const CLOCK = /\b(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([AaPp])\.?\s*[Mm]\.?)?(?![\d:])/g;

export function formatSlotTime(raw: string | null | undefined): string {
    const text = (raw ?? '').trim();
    if (!text || /^\d+$/.test(text)) return ''; // a bare slot id says nothing to a person
    return text.replace(CLOCK, (whole, hh: string, mm: string, ap?: string) => {
        let h = Number(hh);
        if (h > 23 || Number(mm) > 59) return whole;
        let suffix: 'AM' | 'PM';
        if (ap) {
            if (h < 1 || h > 12) return whole;
            suffix = ap.toLowerCase() === 'a' ? 'AM' : 'PM';
        } else {
            suffix = h >= 12 ? 'PM' : 'AM';
            h = h % 12 === 0 ? 12 : h % 12;
        }
        return `${h}:${mm} ${suffix}`;
    });
}
