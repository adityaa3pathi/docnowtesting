'use client';
/**
 * A doctor's pay contract (P13): its history, "Change terms" (from the 1st of next IST month; a first
 * contract applies now and covers past unsettled consults) and "Correct a mistake" (re-prices the
 * contract in force; refused once one of its months is closed). The form shows only the chosen
 * model's fields; amounts are typed in rupees and sent in paise, commission as basis points.
 */
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Badge, Button, Notice } from '@/components/ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorState, LoadingBlock } from '@/components/consult/States';
import { useApi } from '@/hooks/useApi';
import { admin, errorMessage } from '@/lib/consult/api';
import {
    EMPTY_CONTRACT_FORM, contractFormToInput, contractInWords, contractToForm, isFirstContract, istDate, istMonth, monthName, shiftMonth,
    type ContractForm, type ContractKind, type ContractVersion,
} from '@/lib/consult/settlement';
import { cn } from '@/lib/utils';
import { Field, inputCls } from '../shared';

const KINDS: { id: ContractKind; label: string; hint: string }[] = [
    { id: 'COMMISSION', label: 'Commission', hint: 'DocNow keeps a % of each fee' },
    { id: 'MONTHLY', label: 'Payroll, monthly', hint: 'Fixed salary; fees go to DocNow' },
    { id: 'HOURLY', label: 'Payroll, hourly', hint: 'Paid for time online' },
    { id: 'SUBSCRIPTION', label: 'Subscription', hint: 'Doctor keeps fees, pays a plan fee' },
];

/** The version in force now: the latest one that has started. */
export function contractInForce(list: ContractVersion[], now = Date.now()): ContractVersion | null {
    let best: ContractVersion | null = null;
    for (const k of list) {
        const from = new Date(k.effectiveFrom).getTime();
        if (from <= now && (!best || from > new Date(best.effectiveFrom).getTime())) best = k;
    }
    return best;
}

function ContractDialog({ doctorId, mode, first, current, prefill, onClose, onSaved }: {
    doctorId: string;
    mode: 'change' | 'correct';
    first: boolean;
    current: ContractVersion | null;
    /** What the form starts from: the terms being corrected, or the latest version for a change. */
    prefill: ContractVersion | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const [form, setForm] = useState<ContractForm>(prefill ? contractToForm(prefill) : EMPTY_CONTRACT_FORM);
    const [problem, setProblem] = useState<{ field: keyof ContractForm; error: string } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const next = shiftMonth(istMonth(), 1);

    const set = (k: keyof ContractForm) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const err = (k: keyof ContractForm) => (problem?.field === k ? problem.error : undefined);

    async function submit() {
        const parsed = contractFormToInput(form);
        if ('error' in parsed) return setProblem(parsed);
        setProblem(null);
        setError(null);
        setBusy(true);
        try {
            if (mode === 'correct') {
                const r = await admin.correctContract(doctorId, parsed.input);
                toast.success(r.repriced ? `Contract corrected; ${r.repriced} consult${r.repriced > 1 ? 's' : ''} re-priced` : 'Contract corrected');
            } else {
                await admin.setContract(doctorId, parsed.input);
                toast.success(first ? 'Contract set' : `New terms saved from 1 ${monthName(next)}`);
            }
            onSaved();
            onClose();
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    const title = mode === 'correct' ? 'Correct a mistake' : first ? 'Set the contract' : 'Change terms';
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>
                        {mode === 'correct'
                            ? `Fixes the terms in force (${contractInWords(current)}) as if they had been right from the start. Earnings already counted under them are re-priced with correction rows. Refused once one of this contract's months is closed: then use Change terms.`
                            : first
                                ? 'This is the doctor’s first contract: it applies now and covers all their past consults in months not closed yet.'
                                : `The new terms apply from 1 ${monthName(next)}. This month stays on the current terms. If a change for next month is already waiting, this replaces it.`}
                    </DialogDescription>
                </DialogHeader>
                <fieldset>
                    <legend className="mb-2 text-sm font-medium text-gray-700">Pay model</legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                        {KINDS.map((k) => (
                            <label key={k.id} className={cn('flex cursor-pointer gap-2 rounded-xl border p-3 text-sm', form.kind === k.id ? 'border-primary bg-primary/5' : 'border-gray-200')}>
                                <input type="radio" name="contract-kind" value={k.id} checked={form.kind === k.id} onChange={() => setForm((f) => ({ ...f, kind: k.id }))} className="mt-0.5" />
                                <span><span className="block font-semibold text-gray-900">{k.label}</span><span className="text-xs text-gray-500">{k.hint}</span></span>
                            </label>
                        ))}
                    </div>
                </fieldset>
                {form.kind === 'COMMISSION' && (
                    <Field label="DocNow's commission (%)" htmlFor="k-commission" error={err('commission')} hint="Of the full fee, before any promo. e.g. 20">
                        <input id="k-commission" inputMode="decimal" className={inputCls} value={form.commission} onChange={set('commission')} />
                    </Field>
                )}
                {form.kind === 'MONTHLY' && (
                    <Field label="Monthly salary (₹)" htmlFor="k-salary" error={err('salary')} hint="A month that starts part way is paid by days">
                        <input id="k-salary" inputMode="decimal" className={inputCls} value={form.salary} onChange={set('salary')} />
                    </Field>
                )}
                {form.kind === 'HOURLY' && (
                    <Field label="Rate per hour online (₹)" htmlFor="k-hourly" error={err('hourly')}>
                        <input id="k-hourly" inputMode="decimal" className={inputCls} value={form.hourly} onChange={set('hourly')} />
                    </Field>
                )}
                {form.kind === 'SUBSCRIPTION' && (
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Field label="Monthly fee (₹)" htmlFor="k-fee" error={err('fee')}>
                            <input id="k-fee" inputMode="decimal" className={inputCls} value={form.fee} onChange={set('fee')} />
                        </Field>
                        <Field label="Consults included" htmlFor="k-included" error={err('included')}>
                            <input id="k-included" inputMode="numeric" className={inputCls} value={form.included} onChange={set('included')} />
                        </Field>
                        <Field label="Per extra consult (₹)" htmlFor="k-extra" error={err('extra')}>
                            <input id="k-extra" inputMode="decimal" className={inputCls} value={form.extra} onChange={set('extra')} />
                        </Field>
                    </div>
                )}
                {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
                <div className="flex justify-end gap-2 pt-2">
                    <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
                    <Button onClick={submit} loading={busy}>{mode === 'correct' ? 'Save correction' : 'Save contract'}</Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function ContractEditor({ doctorId, onChanged }: { doctorId: string; onChanged?: () => void }) {
    const { data, error, loading, refetch } = useApi(() => admin.contracts(doctorId), [doctorId]);
    const [mode, setMode] = useState<'change' | 'correct' | null>(null);
    // The page's clock for "in force" and "upcoming": fixed per visit, which is all this needs.
    const [now] = useState(() => Date.now());
    const list = data?.contracts ?? [];
    const current = contractInForce(list, now);

    return (
        <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5" aria-labelledby="contract-h">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 id="contract-h" className="text-lg font-semibold text-gray-900">Contract</h2>
                    <p className="mt-0.5 text-sm text-gray-500">{current ? contractInWords(current) : 'No contract yet: this doctor’s months cannot be closed.'}</p>
                </div>
                {data && (
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" onClick={() => setMode('change')}>{list.length ? 'Change terms' : 'Set contract'}</Button>
                        {current && <Button size="sm" variant="outline" onClick={() => setMode('correct')}>Correct a mistake</Button>}
                    </div>
                )}
            </div>
            {loading && !data && <LoadingBlock label="Loading contract" />}
            {error && !data && <ErrorState message={error} onRetry={refetch} />}
            {data && list.length === 0 && <Notice tone="warning">Set a contract to start counting this doctor&apos;s earnings. The first one covers their past consults in months not closed yet.</Notice>}
            {list.length > 0 && (
                <ol className="divide-y divide-gray-100">
                    {[...list].reverse().map((k) => {
                        const upcoming = new Date(k.effectiveFrom).getTime() > now;
                        return (
                            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                                <div className="min-w-0">
                                    <p className="font-medium text-gray-900">{contractInWords(k)}</p>
                                    <p className="text-xs text-gray-500">
                                        {isFirstContract(k)
                                            ? `First contract, set ${istDate(k.startsAt)}: covers earlier unsettled consults`
                                            : `From ${istDate(k.effectiveFrom)}`}
                                        {k.updatedAt && k.createdAt && k.updatedAt !== k.createdAt && ` · last edited ${istDate(k.updatedAt)}`}
                                    </p>
                                </div>
                                {upcoming ? <Badge tone="info">Upcoming</Badge> : k.id === current?.id ? <Badge tone="success">In force</Badge> : <Badge tone="muted">Ended</Badge>}
                            </li>
                        );
                    })}
                </ol>
            )}
            {mode && (
                <ContractDialog
                    doctorId={doctorId}
                    mode={mode}
                    first={list.length === 0}
                    current={current}
                    prefill={mode === 'correct' ? current : (list[list.length - 1] ?? null)}
                    onClose={() => setMode(null)}
                    onSaved={() => {
                        void refetch();
                        onChanged?.();
                    }}
                />
            )}
        </section>
    );
}
