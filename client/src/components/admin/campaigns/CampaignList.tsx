'use client';
/** P14 S2 campaign list: name, kind, status, when, sent / delivered / opened / open rate, Cancel. */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { ChevronRight } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState } from '@/components/ui';
import { LoadingBlock } from '@/components/consult/States';
import { campaigns } from '@/lib/campaigns/api';
import { KIND_LABEL, STATUS_LABEL, cancellable, openRate, whenText } from '@/lib/campaigns/format';
import type { Campaign, CampaignStatus } from '@/lib/campaigns/types';
import { errorMessage } from '@/lib/consult/api';
import { cn } from '@/lib/utils';

type Filter = 'ALL' | CampaignStatus;
const FILTERS: { id: Filter; label: string }[] = [
    { id: 'ALL', label: 'All' },
    { id: 'DRAFT', label: 'Drafts' },
    { id: 'SCHEDULED', label: 'Scheduled' },
    { id: 'SENDING', label: 'Sending' },
    { id: 'SENT', label: 'Sent' },
    { id: 'CANCELLED', label: 'Cancelled' },
];

const n = (x: number) => x.toLocaleString('en-IN');

export function CampaignList() {
    const [filter, setFilter] = useState<Filter>('ALL');
    const [rows, setRows] = useState<Campaign[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [cancelling, setCancelling] = useState<string | null>(null);

    const seq = useRef(0);
    const load = useCallback(async (cursor?: string) => {
        // Only the latest request counts: a slow answer for another tab is dropped.
        const mine = ++seq.current;
        setLoading(true);
        setError(null);
        if (!cursor) { setRows([]); setNext(null); }
        try {
            const r = await campaigns.list({ ...(filter !== 'ALL' ? { status: filter } : {}), ...(cursor ? { cursor } : {}) });
            if (mine !== seq.current) return;
            setRows((x) => (cursor ? [...x, ...r.campaigns] : r.campaigns));
            setNext(r.nextCursor);
        } catch (e) {
            if (mine === seq.current) setError(errorMessage(e));
        } finally {
            if (mine === seq.current) setLoading(false);
        }
    }, [filter]);

    useEffect(() => { void load(); }, [load]);

    async function cancel(c: Campaign) {
        if (!window.confirm(c.status === 'SENDING' ? `Stop sending "${c.name}"? People who already got it keep it.` : `Cancel "${c.name}"?`)) return;
        setCancelling(c.id);
        try {
            await campaigns.cancel(c.id);
            toast.success('Cancelled');
            const fresh = await campaigns.get(c.id);
            setRows((x) => x.map((r) => (r.id === c.id ? fresh : r)));
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setCancelling(null);
        }
    }

    return (
        <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-5">
            <div role="tablist" aria-label="Filter by status" className="flex flex-wrap gap-2">
                {FILTERS.map((f) => (
                    <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}
                        className={cn('rounded-full border px-3 py-1.5 text-sm font-medium', filter === f.id ? 'border-primary bg-primary text-on-primary' : 'border-border bg-surface text-ink hover:border-primary/40')}>
                        {f.label}
                    </button>
                ))}
            </div>

            {loading && !rows.length && <LoadingBlock label="Loading campaigns" />}
            {error && !rows.length && <ErrorState message={error} onRetry={() => load()} />}
            {!loading && !error && rows.length === 0 && (
                <EmptyState title={filter === 'ALL' ? 'No campaigns yet' : 'Nothing here'} body={filter === 'ALL' ? 'Write the first one with New campaign.' : 'No campaign has this status.'} />
            )}

            {rows.length > 0 && (
                <ul className="space-y-2">
                    {rows.map((c) => {
                        const st = STATUS_LABEL[c.status];
                        return (
                            <li key={c.id} className="flex items-center gap-2 rounded-xl border border-border bg-surface">
                                <Link href={`/super-admin/notifications/${c.id}`} className="flex min-w-0 flex-1 items-center gap-3 p-4 hover:bg-surface-subtle">
                                    <div className="min-w-0 flex-1 space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <p className="truncate font-semibold text-ink">{c.name}</p>
                                            <Badge tone={st.tone}>{st.label}</Badge>
                                            <Badge tone={c.kind === 'PROMOTIONAL' ? 'info' : 'muted'}>{KIND_LABEL[c.kind]}</Badge>
                                        </div>
                                        <p className="truncate text-xs text-ink-muted">{c.title}</p>
                                        <p className="text-xs text-ink-muted">{whenText(c)}</p>
                                    </div>
                                    {c.status !== 'DRAFT' && c.status !== 'SCHEDULED' && (
                                        <dl className="hidden shrink-0 grid-cols-4 gap-4 text-right text-xs sm:grid">
                                            <div><dt className="text-ink-muted">Sent</dt><dd className="font-semibold tabular-nums text-ink">{n(c.stats.sent)}</dd></div>
                                            <div><dt className="text-ink-muted">Delivered</dt><dd className="font-semibold tabular-nums text-ink">{n(c.stats.delivered)}</dd></div>
                                            <div><dt className="text-ink-muted">Opened</dt><dd className="font-semibold tabular-nums text-ink">{n(c.stats.opened)}</dd></div>
                                            <div><dt className="text-ink-muted">Open rate</dt><dd className="font-semibold tabular-nums text-ink">{openRate(c.stats)}</dd></div>
                                        </dl>
                                    )}
                                    <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                                </Link>
                                {cancellable(c.status) && (
                                    <Button variant="secondary" size="sm" className="mr-3" onClick={() => cancel(c)} loading={cancelling === c.id}>Cancel</Button>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
            {next && <Button variant="secondary" onClick={() => load(next)} loading={loading}>Show more</Button>}
        </section>
    );
}
