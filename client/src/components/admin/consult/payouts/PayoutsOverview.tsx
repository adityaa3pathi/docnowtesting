'use client';
/**
 * Doctor Payouts (P13 S2), month overview: one row per doctor with a contract or rows that month.
 * Not the lab Settlement Report. A doctor flagged for removal (too many no-shows in a month) is
 * highlighted; removing them stays a manual decision (suspend on the doctor's page).
 */
import { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui';
import { EmptyState, ErrorState, LoadingBlock } from '@/components/consult/States';
import { MonthPicker } from '@/components/consult/settlement/Statement';
import { useApi } from '@/hooks/useApi';
import { admin } from '@/lib/consult/api';
import { MODEL_LABEL, istMonth, money, monthName, statusText, type MonthStatus, type PayoutRow } from '@/lib/consult/settlement';
import { cn } from '@/lib/utils';

type Filter = 'ALL' | MonthStatus;
const FILTERS: { id: Filter; label: string }[] = [
    { id: 'ALL', label: 'All' },
    { id: 'CLOSED', label: 'Awaiting transfer' },
    { id: 'OPEN', label: 'Open' },
    { id: 'PAID', label: 'Paid' },
];

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'warn' | 'bad' }) {
    return (
        <div className="rounded-xl bg-gray-50 px-4 py-3">
            <p className="text-xs font-medium text-gray-500">{label}</p>
            <p className={cn('mt-1 text-xl font-semibold tabular-nums', tone === 'bad' ? 'text-red-600' : tone === 'warn' ? 'text-amber-600' : 'text-gray-900')}>{value}</p>
        </div>
    );
}

function Row({ r, month }: { r: PayoutRow; month: string }) {
    const s = statusText(r.status, { paidAt: r.paidAt, reference: r.paidReference });
    return (
        <li className={cn('rounded-xl border bg-white', r.removalFlag ? 'border-red-300 bg-red-50/40' : 'border-gray-200')}>
            <Link href={`/super-admin/consult-payouts/${r.doctorId}?month=${month}`} className="flex items-center gap-3 p-4 hover:bg-gray-50/60">
                <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate font-semibold text-gray-900">{r.doctorName}</p>
                        <Badge tone={s.tone}>{s.label}</Badge>
                        {r.doctorStatus !== 'APPROVED' && <Badge tone="muted">{r.doctorStatus.toLowerCase()}</Badge>}
                    </div>
                    <p className="text-xs text-gray-500">
                        {r.model ? MODEL_LABEL[r.model] : <span className="text-amber-700">No contract</span>}
                        {' · '}{r.consultCount} {r.consultCount === 1 ? 'consult' : 'consults'}
                        {r.penaltyCount > 0 && <> · {r.penaltyCount} no-show {r.penaltyCount > 1 ? 'penalties' : 'penalty'}</>}
                        {' · '}total {money(r.totalPaise)}
                        {r.carryOutPaise < 0 && <span className="text-red-600"> · {money(-r.carryOutPaise)} owed by the doctor</span>}
                    </p>
                    {r.removalFlag && (
                        <p className="flex items-center gap-1 text-xs font-semibold text-red-700">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Flagged for removal: too many no-shows this month. Decide on the doctor&apos;s page (Suspend).
                        </p>
                    )}
                    {r.status === 'OPEN' && r.earlierMonthOpen && r.firstOpenMonth && (
                        <p className="text-xs text-amber-700">Close {monthName(r.firstOpenMonth)} first.</p>
                    )}
                </div>
                <div className="shrink-0 text-right">
                    <p className="text-xs text-gray-500">{r.status === 'OPEN' ? 'Payable (est.)' : 'Payable'}</p>
                    <p className="font-semibold tabular-nums text-gray-900">{money(r.payablePaise)}</p>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" aria-hidden />
            </Link>
        </li>
    );
}

export function PayoutsOverview({ initialMonth }: { initialMonth?: string }) {
    const latest = istMonth();
    const [month, setMonth] = useState(initialMonth ?? latest);
    const [filter, setFilter] = useState<Filter>('ALL');
    const { data, error, loading, refetch } = useApi(() => admin.payouts(month), [month]);
    const d = data && data.month === month ? data : null;

    const rows = d?.doctors ?? [];
    const shown = filter === 'ALL' ? rows : rows.filter((r) => r.status === filter);
    const awaiting = rows.filter((r) => r.status === 'CLOSED');
    const flagged = rows.filter((r) => r.removalFlag).length;
    const count = (f: Filter) => (f === 'ALL' ? rows.length : rows.filter((r) => r.status === f).length);

    return (
        <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-gray-900">{monthName(month)}</h2>
                <MonthPicker month={month} latest={latest} onChange={setMonth} id="payout-month" />
            </div>

            {loading && !d && <LoadingBlock label="Loading payouts" />}
            {error && !d && <ErrorState message={error} onRetry={refetch} />}
            {d && (
                <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Stat label={`Awaiting transfer (${awaiting.length} ${awaiting.length === 1 ? 'doctor' : 'doctors'})`} value={money(awaiting.reduce((s, r) => s + r.payablePaise, 0))} tone={awaiting.length ? 'warn' : undefined} />
                        <Stat label="Still open" value={String(count('OPEN'))} />
                        <Stat label="Flagged for removal" value={String(flagged)} tone={flagged ? 'bad' : undefined} />
                    </div>

                    <div role="tablist" aria-label="Filter by status" className="flex flex-wrap gap-2">
                        {FILTERS.map((f) => (
                            <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}
                                className={cn('rounded-full border px-3 py-1.5 text-sm font-medium', filter === f.id ? 'border-primary bg-primary text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-primary/40')}>
                                {f.label} <span className="tabular-nums opacity-80">({count(f.id)})</span>
                            </button>
                        ))}
                    </div>

                    {shown.length === 0 ? (
                        <EmptyState title={rows.length === 0 ? 'No doctors to pay' : 'Nothing here'} body={rows.length === 0 ? 'Doctors show up here once they have a contract or activity in this month.' : 'No doctor matches this filter.'} />
                    ) : (
                        <ul className="space-y-2">{shown.map((r) => <Row key={r.doctorId} r={r} month={month} />)}</ul>
                    )}
                    <p className="text-xs text-gray-500">Months are IST calendar months and close in order, one doctor at a time. Open a doctor to close a month, mark it paid, add an adjustment or change their contract.</p>
                </>
            )}
        </section>
    );
}
