'use client';
import { useState } from 'react';
import { Download } from 'lucide-react';
import { Badge, Button, Card, Notice } from '@/components/ui';
import { ErrorState, LoadingBlock } from '@/components/consult/States';
import { MonthPicker, RowsList, TotalsList } from '@/components/consult/settlement/Statement';
import { useDoctor } from '@/components/doctor/DoctorContext';
import { useApi } from '@/hooks/useApi';
import { doctor as doctorApi } from '@/lib/consult/api';
import {
    NOTHING_DUE, contractExplained, contractInWords, istDate, istMonth, monthName, saveTextFile, statementCsv, statusText,
} from '@/lib/consult/settlement';

/**
 * The doctor's earnings and settlement (P13 S2, scope screen 48): one IST month at a time, with the
 * totals, each row, whether it is paid, and a CSV statement. DocNow's margin is never shown (the API
 * leaves it out).
 */
export default function DoctorEarningsPage() {
    const { doctor } = useDoctor();
    const current = istMonth();
    const [month, setMonth] = useState(current);
    const { data, error, loading, refetch } = useApi(() => doctorApi.earnings(month), [month]);
    // useApi keeps the last month while the next one loads: never show it under the new month's name.
    const m = data && data.month === month ? data : null;

    const status = m ? statusText(m.status, m.paid) : null;
    const nothingDue = m?.paid?.reference === NOTHING_DUE;

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold text-ink">Earnings</h1>
                    <p className="text-sm text-ink-muted">What DocNow owes you each month. Months follow Indian time.</p>
                </div>
                <MonthPicker month={month} latest={current} onChange={setMonth} />
            </div>

            {loading && !m && <LoadingBlock label="Loading your earnings" />}
            {error && !m && <ErrorState message={error} onRetry={refetch} />}

            {m && status && (
                <>
                    <Card className="space-y-3 p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h2 className="text-lg font-semibold text-ink">{monthName(m.month)}</h2>
                            <Badge tone={status.tone}>{status.label}</Badge>
                        </div>
                        {m.status === 'OPEN' && (
                            <p className="text-sm text-ink-muted">
                                {m.month === current
                                    ? 'This month is still running. The amounts below are an estimate until DocNow closes the month.'
                                    : 'This month is over but not closed yet. The amounts below are an estimate until DocNow closes it.'}
                            </p>
                        )}
                        {m.status === 'CLOSED' && <p className="text-sm text-ink-muted">The amounts are final. DocNow will transfer the payable amount to your bank account.</p>}
                        {m.status === 'PAID' && m.paid && !nothingDue && (
                            <p className="text-sm text-ink">
                                Transferred on <span className="font-semibold">{istDate(m.paid.paidAt)}</span>, bank reference <span className="font-semibold break-all">{m.paid.reference}</span>.
                            </p>
                        )}
                        {nothingDue && <p className="text-sm text-ink-muted">There was nothing to transfer for this month.</p>}
                        <div className="rounded-lg bg-surface-subtle px-4 py-3">
                            <p className="text-xs font-medium text-ink-muted">Your pay terms</p>
                            <p className="font-semibold text-ink">{contractInWords(m.contract)}</p>
                            <p className="mt-1 text-xs text-ink-muted">{contractExplained(m.contract)}</p>
                        </div>
                    </Card>

                    <Card className="p-5">
                        <h2 className="mb-2 text-lg font-semibold text-ink">Totals</h2>
                        <TotalsList totals={m.totals} model={m.contract?.model ?? null} status={m.status} audience="doctor" />
                    </Card>

                    <Card className="p-5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <h2 className="text-lg font-semibold text-ink">Details</h2>
                            <Button size="sm" variant="outline" onClick={() => saveTextFile(statementCsv(m, doctor.displayName), `docnow-earnings-${m.month}.csv`)}>
                                <Download className="h-4 w-4" aria-hidden /> Download statement (CSV)
                            </Button>
                        </div>
                        <RowsList entries={m.entries} planned={m.planned} model={m.contract?.model ?? null} status={m.status} usage={m.usage} />
                    </Card>

                    <Notice tone="muted">
                        A no-show penalty applies when you never join a booked consult (joining late is not penalised), and it is higher after the first few in a month. Questions about a row? Contact DocNow support.
                    </Notice>
                </>
            )}
        </div>
    );
}
