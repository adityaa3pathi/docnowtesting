/** Pure rules for the video room and prescription screens, kept apart from React so they can be tested. */
import type { ConsultationStatus, Medicine, Prescription, PrescriptionInput } from './types';

/** Must match the server's join window in consultations.room.ts. */
export const JOIN_EARLY_MS = 10 * 60_000;
export const JOIN_LATE_MS = 15 * 60_000;
const JOINABLE: ConsultationStatus[] = ['CONFIRMED', 'WAITING', 'IN_PROGRESS'];

export type JoinWindow =
    | { kind: 'not_joinable' }
    | { kind: 'early'; opensAt: string }
    | { kind: 'open' }
    | { kind: 'ended' };

export function joinWindow(c: { status: ConsultationStatus; startsAt: string; endsAt: string }, nowMs: number): JoinWindow {
    if (!JOINABLE.includes(c.status)) return { kind: 'not_joinable' };
    const opens = Date.parse(c.startsAt) - JOIN_EARLY_MS;
    if (nowMs < opens) return { kind: 'early', opensAt: new Date(opens).toISOString() };
    if (nowMs > Date.parse(c.endsAt) + JOIN_LATE_MS) return { kind: 'ended' };
    return { kind: 'open' };
}

/** The doctor's page re-checks only while the patient might still arrive and the doctor is not in the call. */
export function shouldWatchForPatient(status: ConsultationStatus, inCall: boolean): boolean {
    return !inCall && (status === 'CONFIRMED' || status === 'WAITING');
}

export const emptyMedicine = (): Medicine => ({
    name: '', strength: '', dose: '', frequency: '', doseTimes: [], foodTiming: null, durationDays: null, duration: '', instructions: '',
});

export const DURATION_DAYS_MAX = 365;

/** The row's "or" salt, trimmed; null when the doctor left it empty. */
function cleanAlternative(m: Medicine): { name: string; strength: string } | null {
    const name = (m.alternative?.name ?? '').trim();
    const strength = (m.alternative?.strength ?? '').trim();
    return name || strength ? { name, strength } : null;
}

/** What is wrong with a row's either/or choice, or null. Same rules as the server. */
function alternativeError(m: Medicine): string | null {
    const alt = cleanAlternative(m);
    if (!alt) return null;
    if (!alt.name) return `${m.name}: name the "or" medicine, or remove it.`;
    if (sameName(alt.name, m.name) && sameName(alt.strength, m.strength ?? '')) return `${m.name}: the "or" medicine must be different from the first one.`;
    return null;
}

/** Splits typed test codes on commas, spaces or new lines, dropping blanks and repeats. */
export function parseTestCodes(text: string): string[] {
    return [...new Set(text.split(/[\s,]+/).map((c) => c.trim()).filter(Boolean))];
}

export type BuildResult = { ok: true; body: PrescriptionInput } | { ok: false; error: string };

/** Checks the builder form the same way the server does, so the doctor sees problems before the confirm step. */
export function buildPrescription(rows: Medicine[], codesText: string, advice: string): BuildResult {
    const trimmed: Medicine[] = rows.map((r) => ({
        name: r.name.trim(),
        strength: (r.strength ?? '').trim(),
        dose: r.dose.trim(),
        frequency: r.frequency.trim(),
        doseTimes: r.doseTimes ?? [],
        foodTiming: r.foodTiming ?? null,
        durationDays: r.durationDays ?? null,
        duration: r.duration.trim(),
        instructions: r.instructions.trim(),
        ...(cleanAlternative(r) ? { alternative: cleanAlternative(r) } : {}),
    }));
    const filled = (m: Medicine) => !!(m.name || m.strength || m.dose || m.frequency || m.doseTimes?.length || m.foodTiming || m.durationDays || m.duration || m.instructions || m.alternative);
    const medicines = trimmed.filter(filled);
    if (medicines.some((m) => !m.name)) return { ok: false, error: 'Each medicine needs a name.' };
    const badChoice = medicines.map(alternativeError).find(Boolean);
    if (badChoice) return { ok: false, error: badChoice };
    const badDays = medicines.find((m) => m.durationDays != null && (!Number.isInteger(m.durationDays) || m.durationDays < 1 || m.durationDays > DURATION_DAYS_MAX));
    if (badDays) return { ok: false, error: `${badDays.name}: the duration must be 1 to ${DURATION_DAYS_MAX} days.` };
    if (medicines.length > 20) return { ok: false, error: 'Add at most 20 medicines.' };
    const testCodes = parseTestCodes(codesText);
    if (testCodes.length > 10) return { ok: false, error: 'Add at most 10 tests.' };
    const cleanAdvice = advice.trim();
    if (!medicines.length && !testCodes.length && !cleanAdvice) {
        return { ok: false, error: 'Add at least one medicine, test or advice.' };
    }
    return { ok: true, body: { medicines, testCodes, ...(cleanAdvice ? { advice: cleanAdvice } : {}) } };
}

// ── Saved medicine sets ("BP" = three medicines), client 2026-12-15 ──

export const MAX_MEDICINES = 20;
const isBlank = (m: Medicine) => !(m.name.trim() || (m.strength ?? '').trim() || m.dose.trim() || m.frequency.trim() || m.doseTimes?.length || m.foodTiming || m.durationDays || m.duration.trim() || m.instructions.trim() || cleanAlternative(m));
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Whether two rows share a salt, counting both sides of an either/or, so a set never doubles one up. */
const sharesSalt = (a: Medicine, b: Medicine) =>
    [a.name, a.alternative?.name].some((x) => !!x && [b.name, b.alternative?.name].some((y) => !!y && sameName(x, y)));

/**
 * Adds a saved set to the pad: empty rows make way for it, a medicine already on the list by name is
 * left as the doctor wrote it, and the list stops at 20. Each added medicine is a copy, so editing it
 * here never changes the saved set.
 */
export function addSetToRows(rows: Medicine[], set: { medicines: Medicine[] }) {
    const kept = rows.filter((r) => !isBlank(r));
    const skipped: string[] = [];
    let overLimit = 0;
    const out = [...kept];
    for (const m of set.medicines) {
        if (out.some((r) => sharesSalt(r, m))) skipped.push(m.name);
        else if (out.length >= MAX_MEDICINES) overLimit++;
        else out.push({ ...emptyMedicine(), ...m, doseTimes: [...(m.doseTimes ?? [])] });
    }
    return { rows: out.length ? out : [emptyMedicine()], added: out.length - kept.length, skipped, overLimit };
}

/** The pad's filled medicines, as a set would keep them; an error when one has no name. */
export function setFromRows(rows: Medicine[]): { ok: true; medicines: Medicine[] } | { ok: false; error: string } {
    const medicines = rows.filter((r) => !isBlank(r)).map((r) => ({ ...r, name: r.name.trim(), alternative: cleanAlternative(r) }));
    if (!medicines.length) return { ok: false, error: 'Add the medicines first, then save them as a set.' };
    if (medicines.some((m) => !m.name)) return { ok: false, error: 'Each medicine needs a name.' };
    const badChoice = medicines.map(alternativeError).find(Boolean);
    if (badChoice) return { ok: false, error: badChoice };
    return { ok: true, medicines };
}

export interface BuilderState {
    rows: Medicine[];
    codes: string;
    advice: string;
}

export const emptyBuilder = (): BuilderState => ({ rows: [emptyMedicine()], codes: '', advice: '' });

/** Pre-fills the builder from the current version, so a correction starts from what was issued. */
export function builderFromPrescription(p: Prescription): BuilderState {
    return {
        rows: p.medicines.length ? p.medicines.map((m) => ({ ...emptyMedicine(), ...m })) : [emptyMedicine()],
        codes: p.recommendedTests.map((t) => t.code).join(', '),
        advice: p.advice ?? '',
    };
}

export const REISSUE_REASON_MIN = 5;
export const REISSUE_REASON_MAX = 300;
