'use client';

/**
 * Saved medicine sets on the prescription pad (client, 2026-12-15): "BP" = Telmisartan + Amlodipine +
 * Ecosprin, added in one tap and still editable for this patient. The doctor saves the medicines
 * already on the pad as a new set, or deletes one they no longer use.
 */
import { useEffect, useState } from 'react';
import { Layers, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { ConfirmDialog } from '@/components/consult/ConfirmDialog';
import { doctor as doctorApi, errorMessage } from '@/lib/consult/api';
import { medicineParts } from '@/lib/consult/medicine';
import { setFromRows } from '@/lib/consult/room';
import type { Medicine, MedicineSet } from '@/lib/consult/types';

interface Props {
    /** The medicines on the pad now, for "Save as a set". */
    rows: Medicine[];
    onAdd: (set: MedicineSet) => void;
}

export function MedicineSets({ rows, onAdd }: Props) {
    const [sets, setSets] = useState<MedicineSet[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [naming, setNaming] = useState(false);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
    const [removing, setRemoving] = useState<MedicineSet | null>(null);

    useEffect(() => {
        let alive = true;
        doctorApi
            .medicineSets()
            .then((r) => alive && setSets(r.sets))
            .catch(() => alive && setFailed(true));
        return () => {
            alive = false;
        };
    }, []);

    async function save() {
        const built = setFromRows(rows);
        if (!built.ok) return setMessage({ tone: 'error', text: built.error });
        if (!name.trim()) return setMessage({ tone: 'error', text: 'Name the set, e.g. BP.' });
        setBusy(true);
        setMessage(null);
        try {
            const saved = await doctorApi.saveMedicineSet({ name: name.trim(), medicines: built.medicines });
            setSets((cur) => [...(cur ?? []), saved].sort((a, b) => a.name.localeCompare(b.name)));
            setMessage({ tone: 'ok', text: `Saved "${saved.name}" with ${built.medicines.length} ${built.medicines.length === 1 ? 'medicine' : 'medicines'}.` });
            setNaming(false);
            setName('');
        } catch (e) {
            setMessage({ tone: 'error', text: errorMessage(e) });
        } finally {
            setBusy(false);
        }
    }

    async function remove(set: MedicineSet) {
        try {
            await doctorApi.deleteMedicineSet(set.id);
            setSets((cur) => (cur ?? []).filter((s) => s.id !== set.id));
        } catch (e) {
            setMessage({ tone: 'error', text: errorMessage(e) });
        }
    }

    return (
        <div className="space-y-2 rounded-xl border border-dashed border-border p-3" aria-label="Saved medicine sets">
            <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                <Layers className="h-3.5 w-3.5" aria-hidden /> Saved sets
            </p>
            {failed ? (
                <p className="text-sm text-muted-foreground">Could not load your saved sets.</p>
            ) : sets === null ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
            ) : sets.length === 0 ? (
                <p className="text-sm text-muted-foreground">No sets yet. Write the medicines you often give together, then save them as a set.</p>
            ) : (
                <ul className="flex flex-wrap gap-2">
                    {sets.map((s) => (
                        <li key={s.id} className="flex items-center rounded-lg border border-primary/30 bg-primary/5">
                            <button
                                type="button"
                                onClick={() => onAdd(s)}
                                title={s.medicines.map((m) => medicineParts(m).title).join(', ')}
                                aria-label={`Add set ${s.name}: ${s.medicines.map((m) => [m.name, m.alternative?.name].filter(Boolean).join(' or ')).join(', ')}`}
                                className="flex items-center gap-1 px-2.5 py-1.5 text-sm font-semibold text-primary"
                            >
                                <Plus className="h-3.5 w-3.5" aria-hidden /> {s.name}
                                <span className="font-normal text-muted-foreground">({s.medicines.length})</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setRemoving(s)}
                                aria-label={`Delete set ${s.name}`}
                                className="border-l border-primary/20 px-1.5 py-1.5 text-gray-500 hover:text-destructive"
                            >
                                <X className="h-3.5 w-3.5" aria-hidden />
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {naming ? (
                <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="medicine-set-name" className="sr-only">Set name</label>
                    <input
                        id="medicine-set-name"
                        value={name}
                        maxLength={60}
                        placeholder="Name, e.g. BP"
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }}
                        className="min-w-0 flex-1 rounded-xl border border-border bg-input px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring"
                    />
                    <Button size="sm" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save set'}</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => { setNaming(false); setMessage(null); }}>Cancel</Button>
                </div>
            ) : (
                <button type="button" onClick={() => { setNaming(true); setMessage(null); }} className="text-sm font-semibold text-primary hover:underline">
                    Save these medicines as a set
                </button>
            )}
            {message ? (
                <p role={message.tone === 'error' ? 'alert' : 'status'} className={message.tone === 'error' ? 'text-sm text-destructive' : 'text-sm text-success'}>
                    {message.text}
                </p>
            ) : null}

            <ConfirmDialog
                open={removing !== null}
                title={`Delete the set "${removing?.name ?? ''}"?`}
                description="Prescriptions already written are not changed."
                confirmLabel="Delete set"
                destructive
                onConfirm={async () => { if (removing) await remove(removing); setRemoving(null); }}
                onClose={() => setRemoving(null)}
            />
        </div>
    );
}
