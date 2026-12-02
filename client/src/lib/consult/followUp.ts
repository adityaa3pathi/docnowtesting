/** P12 follow-ups: the doctor's follow-up day (IST, YYYY-MM-DD) shown as text. */

const dayLabel = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/**
 * "Thu, 10 Dec 2026" for 2026-12-10. The day is a calendar day, so it is never shifted by a time zone.
 * Built from parts: ICU versions differ on the commas in en-IN ("10 Dec, 2026" on newer ones).
 */
export function formatFollowUpDay(day: string): string {
    const d = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return day;
    const part = (type: Intl.DateTimeFormatPartTypes) => dayLabel.formatToParts(d).find((p) => p.type === type)?.value ?? '';
    return `${part('weekday')}, ${part('day')} ${part('month')} ${part('year')}`;
}

/** One line for record views: the day (and note) on new notes, the days number on old ones. */
export function followUpLine(n: { followUpOn?: string | null; followUpNote?: string | null; followUpDays?: number | null } | null | undefined): string | null {
    if (!n) return null;
    if (n.followUpOn) return `Follow-up on ${formatFollowUpDay(n.followUpOn)}${n.followUpNote ? `: ${n.followUpNote}` : ''}`;
    return n.followUpDays ? `Follow-up advised in ${n.followUpDays} days` : null;
}
