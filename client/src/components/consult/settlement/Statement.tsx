'use client';
/**
 * One month's settlement, shared by the doctor's Earnings page and the super admin's Doctor Payouts
 * page (P13 S2): the totals, then each row with a plain label. An open month's month-end rows are
 * shown apart and labelled as an estimate.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui';
import { formatIstDay } from '@/lib/consult/time';
import {
    money, monthName, recentMonths, rowLabel, shiftMonth, signedMoney,
    type LedgerRow, type MonthStatus, type PayModel, type PlannedRow, type SubscriptionUsage, type Totals,
} from '@/lib/consult/settlement';
import { cn } from '@/lib/utils';

/** A month select with previous and next buttons; months after `latest` are not offered. */
export function MonthPicker({ month, latest, onChange, id = 'settlement-month', count = 24 }: { month: string; latest: string; onChange: (m: string) => void; id?: string; count?: number }) {
    const months = recentMonths(latest, count);
    if (!months.includes(month)) months.push(month);
    const oldest = months[months.length - 1];
    return (
        <div className="flex items-center gap-2">
            <label htmlFor={id} className="sr-only">Month</label>
            <button type="button" aria-label="Previous month" disabled={month <= oldest} onClick={() => onChange(shiftMonth(month, -1))}
                className="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface text-ink disabled:opacity-40">
                <ChevronLeft className="h-5 w-5" aria-hidden />
            </button>
            <select id={id} value={month} onChange={(e) => onChange(e.target.value)}
                className="h-11 min-w-0 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-ink">
                {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </select>
            <button type="button" aria-label="Next month" disabled={month >= latest} onClick={() => onChange(shiftMonth(month, 1))}
                className="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface text-ink disabled:opacity-40">
                <ChevronRight className="h-5 w-5" aria-hidden />
            </button>
        </div>
    );
}

function Line({ label, value, strong, hint, tone }: { label: string; value: string; strong?: boolean; hint?: string; tone?: 'bad' }) {
    return (
        <div className="flex items-baseline justify-between gap-4 py-1.5">
            <dt className={cn('text-sm', strong ? 'font-semibold text-ink' : 'text-ink-muted')}>
                {label}
                {hint && <span className="block text-xs font-normal text-ink-muted">{hint}</span>}
            </dt>
            <dd className={cn('shrink-0 tabular-nums', strong ? 'text-lg font-bold text-ink' : 'text-sm font-medium text-ink', tone === 'bad' && 'text-danger-ink')}>{value}</dd>
        </div>
    );
}

/**
 * The month's totals. `audience` changes only the wording of the carry: a doctor reads "you owe",
 * an admin "owed by the doctor".
 */
export function TotalsList({ totals, model, status, audience }: { totals: Totals; model: PayModel | null; status: MonthStatus; audience: 'doctor' | 'admin' }) {
    const t = totals;
    const estimate = status === 'OPEN';
    return (
        <dl className="divide-y divide-border">
            <Line label="Consults" value={String(t.consultCount)} />
            <Line label="Consult earnings" value={money(t.earningsPaise)} hint={model === 'PAYROLL' ? 'Fees go to DocNow under payroll' : undefined} />
            <Line label="No-show penalties" value={money(t.penaltiesPaise)} tone={t.penaltiesPaise < 0 ? 'bad' : undefined} />
            {(model === 'PAYROLL' || t.payrollPaise !== 0) && <Line label={estimate ? 'Salary or hours (estimate)' : 'Salary or hours'} value={money(t.payrollPaise)} />}
            {(model === 'SUBSCRIPTION' || t.subscriptionPaise !== 0) && <Line label={estimate ? 'Subscription fee and extras (estimate)' : 'Subscription fee and extras'} value={money(t.subscriptionPaise)} />}
            <Line label="Adjustments" value={money(t.adjustmentsPaise)} />
            <Line label="Carried in from last month" value={money(t.carryInPaise)} tone={t.carryInPaise < 0 ? 'bad' : undefined} />
            <Line label={estimate ? 'Payable (estimate)' : 'Payable'} value={money(t.payablePaise)} strong />
            {t.carryOutPaise < 0 && (
                <Line
                    label="Carried to next month"
                    value={money(t.carryOutPaise)}
                    tone="bad"
                    hint={audience === 'doctor' ? 'You owe this. It comes off next month’s payout.' : 'Owed by the doctor. It comes off their next payout.'}
                />
            )}
            {t.carryOutPaise === 0 && <Line label="Carried to next month" value={money(0)} />}
        </dl>
    );
}

/** The rows, oldest first, then (open month only) the month-end rows as an estimate. */
export function RowsList({ entries, planned, model, status, usage, renderExtra }: {
    entries: LedgerRow[];
    planned: PlannedRow[];
    model: PayModel | null;
    status: MonthStatus;
    usage: SubscriptionUsage | null;
    /** Extra detail per row (admin only: card part, discount). */
    renderExtra?: (r: LedgerRow) => React.ReactNode;
}) {
    return (
        <div className="space-y-4">
            {usage && (
                <p className="text-sm text-ink">
                    Plan consults: <span className="font-semibold tabular-nums">used {usage.used} of {usage.included}</span>
                    {usage.used > usage.included && <span className="text-ink-muted"> ({usage.used - usage.included} extra)</span>}
                </p>
            )}
            {entries.length === 0 && planned.length === 0 ? (
                <p className="py-6 text-center text-sm text-ink-muted">Nothing in this month yet.</p>
            ) : (
                <ul className="divide-y divide-border">
                    {entries.map((r) => {
                        const { label, detail } = rowLabel(r, model);
                        return (
                            <li key={r.id} className="flex items-start justify-between gap-3 py-3">
                                <div className="min-w-0">
                                    <p className="text-sm font-semibold text-ink">{label}</p>
                                    <p className="text-xs text-ink-muted">
                                        {r.kind === 'PAYROLL' || r.kind === 'SUBSCRIPTION_FEE' || r.kind === 'SUBSCRIPTION_EXTRA' ? 'Month end' : formatIstDay(r.eventAt)}
                                        {detail && <> · <span className="break-words">{detail}</span></>}
                                    </p>
                                    {renderExtra?.(r)}
                                </div>
                                <p className={cn('shrink-0 text-sm font-semibold tabular-nums', r.amountPaise < 0 ? 'text-danger-ink' : 'text-ink')}>{signedMoney(r.amountPaise)}</p>
                            </li>
                        );
                    })}
                </ul>
            )}
            {status === 'OPEN' && planned.length > 0 && (
                <div className="rounded-lg border border-dashed border-border-strong p-3">
                    <div className="mb-1 flex items-center gap-2">
                        <p className="text-sm font-semibold text-ink">Month end</p>
                        <Badge tone="info">Estimate</Badge>
                    </div>
                    <p className="mb-2 text-xs text-ink-muted">Worked out from the month so far. The final amounts are set when the month closes.</p>
                    <ul className="divide-y divide-border">
                        {planned.map((r) => {
                            const { label, detail } = rowLabel({ ...r, feePaise: null, gatewayPaise: null, penaltyNumber: null }, model);
                            return (
                                <li key={`${r.kind}-${r.note}`} className="flex items-start justify-between gap-3 py-2">
                                    <div className="min-w-0">
                                        <p className="text-sm font-semibold text-ink">{label} <span className="font-normal text-ink-muted">(estimate)</span></p>
                                        {detail && <p className="break-words text-xs text-ink-muted">{detail}</p>}
                                    </div>
                                    <p className={cn('shrink-0 text-sm font-semibold tabular-nums', r.amountPaise < 0 ? 'text-danger-ink' : 'text-ink')}>{signedMoney(r.amountPaise)}</p>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </div>
    );
}
