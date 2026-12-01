'use client';
/**
 * Doctor Payouts (P13 S2), one doctor's month: the rows and totals, then close the month, mark it
 * paid, add an adjustment, and the contract editor. Months close in order and never reopen; the
 * server enforces every rule, this page explains them and shows its refusals.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { Badge, Button, Notice } from '@/components/ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorState, LoadingBlock } from '@/components/consult/States';
import { MonthPicker, RowsList, TotalsList } from '@/components/consult/settlement/Statement';
import { useApi } from '@/hooks/useApi';
import { admin, errorMessage } from '@/lib/consult/api';
import {
    NOTHING_DUE, contractInWords, dayAfterMonth, istDate, istDayKey, istMonth, money, monthName, newRequestId, rupeesToPaise, shiftMonth, statusText,
    type AdminLedgerRow, type AdminMonthStatement, type LedgerRow, type Totals,
} from '@/lib/consult/settlement';
import { cn } from '@/lib/utils';
import { ContractEditor } from './ContractEditor';
import { Field, inputCls } from '../shared';

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
    return (
        <section className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
                {action}
            </div>
            {children}
        </section>
    );
}

function DialogButtons({ busy, onClose, onSubmit, label, disabled }: { busy: boolean; onClose: () => void; onSubmit: () => void; label: string; disabled?: boolean }) {
    return (
        <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button onClick={onSubmit} loading={busy} disabled={disabled}>{label}</Button>
        </div>
    );
}

/** Runs one dialog action: busy state, the server's refusal shown in the dialog. */
function useAction() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function run(fn: () => Promise<void>) {
        setBusy(true);
        setError(null);
        try {
            await fn();
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }
    return { busy, error, run };
}

function CloseDialog({ st, totals, onClose, onDone }: { st: AdminMonthStatement; totals: Totals; onClose: () => void; onDone: () => void }) {
    const a = useAction();
    return (
        <Dialog open onOpenChange={(open) => !open && !a.busy && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Close {monthName(st.month)} for {st.doctor.displayName}?</DialogTitle>
                    <DialogDescription>
                        The month-end rows are written and the totals are locked for good: a closed month never reopens. Anything that happens later goes into {monthName(shiftMonth(st.month, 1))}.
                        {totals.payablePaise === 0 && ' Nothing is payable, so it is marked done with nothing to transfer.'}
                    </DialogDescription>
                </DialogHeader>
                <TotalsList totals={totals} model={st.contract?.model ?? null} status="OPEN" audience="admin" />
                <p className="text-xs text-gray-500">The server counts once more as it closes; the locked totals show on this page afterwards.</p>
                {a.error && <p role="alert" className="text-sm font-semibold text-destructive">{a.error}</p>}
                <DialogButtons busy={a.busy} onClose={onClose} label="Close month" onSubmit={() => a.run(async () => {
                    const s = await admin.closePayoutMonth(st.doctor.id, st.month);
                    toast.success(s.paidReference === NOTHING_DUE ? 'Month closed: nothing to pay' : `Month closed: ${money(s.payablePaise)} to transfer`);
                    onDone();
                    onClose();
                })} />
            </DialogContent>
        </Dialog>
    );
}

function PaidDialog({ st, payablePaise, onClose, onDone }: { st: AdminMonthStatement; payablePaise: number; onClose: () => void; onDone: () => void }) {
    const today = istDayKey();
    const earliest = dayAfterMonth(st.month);
    const [reference, setReference] = useState('');
    const [paidOn, setPaidOn] = useState(today < earliest ? earliest : today);
    const a = useAction();
    const valid = reference.trim().length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(paidOn) && paidOn >= earliest && paidOn <= today;
    return (
        <Dialog open onOpenChange={(open) => !open && !a.busy && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Mark {monthName(st.month)} paid</DialogTitle>
                    <DialogDescription>Record the bank transfer of {money(payablePaise)} to {st.doctor.displayName}. This cannot be undone.</DialogDescription>
                </DialogHeader>
                <Field label="Bank reference (UTR)" htmlFor="paid-ref" hint="At least 3 characters">
                    <input id="paid-ref" className={inputCls} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
                </Field>
                <Field label="Transfer date" htmlFor="paid-on" hint={`Between ${istDate(`${earliest}T00:00:00+05:30`)} and today`}>
                    <input id="paid-on" type="date" className={inputCls} value={paidOn} min={earliest} max={today} onChange={(e) => setPaidOn(e.target.value)} />
                </Field>
                {a.error && <p role="alert" className="text-sm font-semibold text-destructive">{a.error}</p>}
                <DialogButtons busy={a.busy} onClose={onClose} label="Mark paid" disabled={!valid} onSubmit={() => a.run(async () => {
                    await admin.markPayoutPaid(st.doctor.id, st.month, { reference: reference.trim(), paidOn });
                    toast.success('Marked paid');
                    onDone();
                    onClose();
                })} />
            </DialogContent>
        </Dialog>
    );
}

function AdjustDialog({ doctorId, doctorName, onClose, onDone }: { doctorId: string; doctorName: string; onClose: () => void; onDone: () => void }) {
    // One id per dialog open: a double click or a retry after a lost reply writes one row.
    const [requestId] = useState(newRequestId);
    const [direction, setDirection] = useState<'add' | 'take'>('add');
    const [amount, setAmount] = useState('');
    const [reason, setReason] = useState('');
    const a = useAction();
    const paise = rupeesToPaise(amount);
    const valid = !!paise && paise <= 100_000_000 && reason.trim().length >= 3;
    const into = monthName(istMonth());
    return (
        <Dialog open onOpenChange={(open) => !open && !a.busy && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Adjustment for {doctorName}</DialogTitle>
                    <DialogDescription>An adjustment goes into the month running now, {into}, whatever month you are looking at. The doctor sees it with your reason.</DialogDescription>
                </DialogHeader>
                <fieldset>
                    <legend className="mb-2 text-sm font-medium text-gray-700">Direction</legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                        {([['add', 'Pay the doctor more'], ['take', 'Take back from the doctor']] as const).map(([id, label]) => (
                            <label key={id} className={cn('flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-sm font-medium', direction === id ? 'border-primary bg-primary/5' : 'border-gray-200')}>
                                <input type="radio" name="adj-direction" checked={direction === id} onChange={() => setDirection(id)} /> {label}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <Field label="Amount (₹)" htmlFor="adj-amount" error={amount && !paise ? 'Enter an amount in rupees, up to 2 decimals' : undefined}>
                    <input id="adj-amount" inputMode="decimal" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} />
                </Field>
                <Field label="Reason" htmlFor="adj-reason" hint="Required, 3 to 300 characters. Shown to the doctor.">
                    <textarea id="adj-reason" className={cn(inputCls, 'min-h-20 py-2')} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
                </Field>
                {a.error?.includes('already used') && (
                    <p className="text-sm text-gray-700">An earlier try from this dialog was saved with a different amount. Close the dialog and check the rows before adding another adjustment.</p>
                )}
                {paise ? <p className="text-sm text-gray-700">Writes <span className="font-semibold tabular-nums">{direction === 'add' ? '+' : ''}{money(direction === 'add' ? paise : -paise)}</span> into {into}.</p> : null}
                {a.error && <p role="alert" className="text-sm font-semibold text-destructive">{a.error}</p>}
                <DialogButtons busy={a.busy} onClose={onClose} label="Add adjustment" disabled={!valid} onSubmit={() => a.run(async () => {
                    await admin.addPayoutAdjustment(doctorId, { amountPaise: direction === 'add' ? paise! : -paise!, reason: reason.trim(), requestId });
                    toast.success(`Adjustment added to ${into}`);
                    onDone();
                    onClose();
                })} />
            </DialogContent>
        </Dialog>
    );
}

/** Admin-only detail under a row: how a consult's money split, and the removal flag. */
function RowExtra({ r }: { r: LedgerRow }) {
    const x = r as AdminLedgerRow;
    if (x.kind === 'CONSULT_EARNING') {
        return (
            <p className="text-xs text-gray-500">
                {x.cardPaise ? `Card ${money(x.cardPaise)}` : 'Wallet or free'}
                {x.discountPaise ? ` · promo ${money(x.discountPaise)}` : ''}
                {x.gatewayPaise ? ` · gateway ${money(x.gatewayPaise)}` : ''}
                {x.consultationId && <> · <Link className="text-primary hover:underline" href={`/super-admin/consult-appointments/${x.consultationId}`}>consultation</Link></>}
            </p>
        );
    }
    if (x.kind === 'NO_SHOW_PENALTY') {
        return (
            <p className="text-xs text-gray-500">
                {x.removalFlag && <Badge tone="danger" className="mr-1">Removal flag</Badge>}
                {x.consultationId && <Link className="text-primary hover:underline" href={`/super-admin/consult-appointments/${x.consultationId}`}>consultation</Link>}
            </p>
        );
    }
    return null;
}

export function DoctorPayout({ doctorId, initialMonth }: { doctorId: string; initialMonth: string }) {
    const router = useRouter();
    const latest = istMonth();
    const [month, setMonthState] = useState(initialMonth);
    const [dialog, setDialog] = useState<'close' | 'paid' | 'adjust' | null>(null);
    const { data, error, loading, refetch } = useApi(() => admin.payoutMonth(doctorId, month), [doctorId, month]);
    const st = data && data.month === month ? data : null;

    const setMonth = (m: string) => {
        setMonthState(m);
        router.replace(`/super-admin/consult-payouts/${doctorId}?month=${m}`, { scroll: false });
    };

    const totals: Totals | null = st ? (st.totals ?? st.settlement) : null;
    const paid = st?.settlement ? { paidAt: st.settlement.paidAt, reference: st.settlement.paidReference } : null;
    const status = st ? statusText(st.status, paid) : null;
    const over = month < latest;
    const flagged = st?.entries.some((e) => e.removalFlag);

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="truncate text-2xl font-bold text-gray-900">{st?.doctor.displayName ?? 'Doctor payout'}</h1>
                    <Link href={`/super-admin/consult-doctors/${doctorId}`} className="text-sm text-primary hover:underline">Doctor profile and status</Link>
                </div>
                <MonthPicker month={month} latest={latest} onChange={setMonth} id="doctor-payout-month" />
            </div>

            {loading && !st && <LoadingBlock label="Loading the month" />}
            {error && !st && <ErrorState message={error} onRetry={refetch} />}

            {st && totals && status && (
                <>
                    <Section title={monthName(st.month)} action={<Badge tone={status.tone}>{status.label}</Badge>}>
                        <p className="text-sm text-gray-700">Terms: <span className="font-semibold">{contractInWords(st.contract)}</span>{st.settlement && ' (as closed)'}</p>
                        {flagged && (
                            <Notice tone="danger" title="Flagged for removal">
                                Too many no-shows in a month. Removal is your decision: suspend the doctor from their <Link className="underline" href={`/super-admin/consult-doctors/${doctorId}`}>profile page</Link> if needed.
                            </Notice>
                        )}
                        {st.status === 'OPEN' && st.earlierMonthOpen && (
                            <Notice tone="warning" title="An earlier month is still open"
                                action={st.firstOpenMonth ? <Button size="sm" variant="outline" onClick={() => setMonth(st.firstOpenMonth!)}>Go to {monthName(st.firstOpenMonth)}</Button> : undefined}>
                                Months close in order. {st.firstOpenMonth ? `Close ${monthName(st.firstOpenMonth)} first.` : 'Close the earlier one first.'} Until then this month shows no carry from before.
                            </Notice>
                        )}
                        {st.status === 'OPEN' && st.beforeStart && (
                            <Notice tone="muted">Nothing to settle: {st.firstOpenMonth ? `this doctor's payouts start in ${monthName(st.firstOpenMonth)}.` : 'this doctor has no contract or activity yet.'}</Notice>
                        )}
                        {st.status === 'OPEN' && !st.beforeStart && !over && <p className="text-sm text-gray-500">This month is still running: totals are an estimate. It can be closed from 1 {monthName(shiftMonth(st.month, 1))}.</p>}
                        {st.status === 'OPEN' && !st.beforeStart && over && !st.contract && <Notice tone="warning">Set this doctor&apos;s contract (below) before closing the month.</Notice>}
                        {st.status === 'PAID' && st.settlement && st.settlement.paidReference !== NOTHING_DUE && (
                            <p className="text-sm text-gray-700">Paid on <span className="font-semibold">{istDate(st.settlement.paidAt!)}</span>, reference <span className="break-all font-semibold">{st.settlement.paidReference}</span>.</p>
                        )}
                        {st.status === 'PAID' && st.settlement?.paidReference === NOTHING_DUE && <p className="text-sm font-semibold text-gray-700">Nothing to pay for this month.</p>}
                        {st.settlement && <p className="text-xs text-gray-500">Closed {istDate(st.settlement.closedAt)}. Closed months never change; later rows go into the next open month.</p>}
                        <div className="flex flex-wrap gap-2 pt-1">
                            {st.status === 'OPEN' && st.closable && <Button onClick={() => setDialog('close')} disabled={st.earlierMonthOpen}>Close month</Button>}
                            {st.status === 'CLOSED' && <Button onClick={() => setDialog('paid')}>Mark paid</Button>}
                            <Button variant="outline" onClick={() => setDialog('adjust')}>Add adjustment</Button>
                        </div>
                    </Section>

                    <Section title="Totals">
                        <TotalsList totals={totals} model={st.contract?.model ?? null} status={st.status} audience="admin" />
                    </Section>

                    <Section title="Rows">
                        <RowsList entries={st.entries} planned={st.planned} model={st.contract?.model ?? null} status={st.status} usage={st.usage} renderExtra={(r) => <RowExtra r={r} />} />
                    </Section>
                </>
            )}

            <ContractEditor doctorId={doctorId} onChanged={() => void refetch()} />

            {st && totals && dialog === 'close' && <CloseDialog st={st} totals={totals} onClose={() => setDialog(null)} onDone={() => void refetch()} />}
            {st && totals && dialog === 'paid' && <PaidDialog st={st} payablePaise={totals.payablePaise} onClose={() => setDialog(null)} onDone={() => void refetch()} />}
            {dialog === 'adjust' && <AdjustDialog doctorId={doctorId} doctorName={st?.doctor.displayName ?? 'this doctor'} onClose={() => setDialog(null)} onDone={() => void refetch()} />}
        </div>
    );
}
