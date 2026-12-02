'use client';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { doctor as doctorApi, errorMessage } from '@/lib/consult/api';
import { formatIstTime } from '@/lib/consult/time';
import { formatFollowUpDay } from '@/lib/consult/followUp';
import type { ConsultNote, NoteInput } from '@/lib/consult/types';

const FIELDS = [
    { key: 'complaints', label: 'Complaints', max: 2000 },
    { key: 'findings', label: 'Findings', max: 2000 },
    { key: 'diagnosis', label: 'Diagnosis', max: 1000 },
    { key: 'advice', label: 'Advice', max: 2000 },
] as const;

type Key = (typeof FIELDS)[number]['key'];
type Form = Record<Key, string> & { followUpOn: string; followUpNote: string };

const fromNote = (n: ConsultNote | null): Form => ({
    complaints: n?.complaints ?? '', findings: n?.findings ?? '', diagnosis: n?.diagnosis ?? '', advice: n?.advice ?? '',
    followUpOn: n?.followUpOn ?? '', followUpNote: n?.followUpNote ?? '',
});

const fieldCls = 'w-full rounded-xl border border-border bg-input p-3 text-sm outline-none focus:ring-2 focus:ring-ring disabled:opacity-60';

interface Props {
    consultationId: string;
    note: ConsultNote | null;
    /** Why notes cannot be edited right now, or null when they can. */
    lockedReason: string | null;
    /** The days the follow-up may be set on (IST, YYYY-MM-DD), from the server. */
    followUpRange?: { min: string; max: string };
}

/** Private doctor notes. Saves when a field loses focus, or on Save. */
export function NotesForm({ consultationId, note, lockedReason, followUpRange }: Props) {
    const [form, setForm] = useState<Form>(() => fromNote(note));
    const saved = useRef(JSON.stringify(fromNote(note)));
    const [savedAt, setSavedAt] = useState<string | null>(note?.updatedAt ?? null);
    // A day was saved at some point: clearing the field must clear it on the server too.
    const hadDay = useRef(!!note?.followUpOn);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const locked = lockedReason !== null;

    async function save(force: boolean) {
        const snapshot = JSON.stringify(form);
        if (locked || saving || (!force && snapshot === saved.current)) return;
        const day = form.followUpOn.trim();
        if (followUpRange && day && (day < followUpRange.min || day > followUpRange.max)) {
            setError(`Pick a follow-up date from ${formatFollowUpDay(followUpRange.min)} to ${formatFollowUpDay(followUpRange.max)}.`);
            return;
        }
        const body: NoteInput = { complaints: form.complaints, findings: form.findings, diagnosis: form.diagnosis, advice: form.advice };
        // No day and none saved before: leave the follow-up alone (an old "in N days" note keeps its number).
        if (day || hadDay.current) {
            body.followUpOn = day || null;
            body.followUpNote = day ? form.followUpNote : null;
        }
        setSaving(true);
        setError(null);
        try {
            const res = await doctorApi.saveNotes(consultationId, body);
            saved.current = snapshot;
            hadDay.current = !!day;
            setSavedAt(res.updatedAt);
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setSaving(false);
        }
    }

    const set = (key: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));

    return (
        <section aria-label="Notes" className="space-y-3 rounded-2xl border border-border bg-white p-4">
            <div className="flex items-center justify-between gap-2">
                <h2 className="font-bold text-foreground">Notes</h2>
                <p aria-live="polite" className="text-xs text-muted-foreground">
                    {saving ? 'Saving...' : savedAt ? `Saved ${formatIstTime(savedAt)}` : ''}
                </p>
            </div>
            {lockedReason && <p className="rounded-xl bg-gray-100 px-3 py-2 text-sm text-gray-700">{lockedReason}</p>}
            {FIELDS.map((f) => (
                <div key={f.key}>
                    <label htmlFor={`note-${f.key}`} className="mb-1 block text-sm font-semibold text-foreground">{f.label}</label>
                    <textarea id={`note-${f.key}`} value={form[f.key]} maxLength={f.max} disabled={locked}
                        onChange={set(f.key)} onBlur={() => void save(false)} className={`${fieldCls} min-h-20`} />
                </div>
            ))}
            <div>
                <label htmlFor="note-followup" className="mb-1 block text-sm font-semibold text-foreground">Follow-up date</label>
                <input id="note-followup" type="date" min={followUpRange?.min} max={followUpRange?.max} value={form.followUpOn} disabled={locked}
                    onChange={set('followUpOn')} onBlur={() => void save(false)} className={fieldCls} />
                {!form.followUpOn && note?.followUpDays && !note.followUpOn ? (
                    <p className="mt-1 text-xs text-muted-foreground">Saved earlier as &quot;in {note.followUpDays} days&quot;. Pick a date to remind the patient.</p>
                ) : (
                    <p className="mt-1 text-xs text-muted-foreground">The patient gets a reminder to book with you the day before.</p>
                )}
            </div>
            {form.followUpOn && (
                <div>
                    <label htmlFor="note-followup-note" className="mb-1 block text-sm font-semibold text-foreground">Follow-up for (optional)</label>
                    <input id="note-followup-note" type="text" maxLength={300} placeholder="e.g. Review sugar readings" value={form.followUpNote} disabled={locked}
                        onChange={set('followUpNote')} onBlur={() => void save(false)} className={fieldCls} />
                </div>
            )}
            {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
            {!locked && (
                <Button variant="outline" size="sm" disabled={saving} onClick={() => void save(true)}>Save notes</Button>
            )}
        </section>
    );
}
