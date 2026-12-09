'use client';
/**
 * Manager → Follow-up Queries: customers whose doctor missed their free follow-up and its free
 * rebook (or the 30-day rebook window ran out). Staff reply (the customer sees it on the booking
 * page) and resolve. Logistics only: names, times, statuses; never clinical notes.
 */
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Button, Notice } from '@/components/ui';
import { PageHeader, inputCls } from '@/components/admin/consult/shared';
import { EmptyState, ErrorState, LoadingBlock } from '@/components/consult/States';
import { useApi } from '@/hooks/useApi';
import { errorMessage, manager } from '@/lib/consult/api';
import { statusInfo } from '@/lib/consult/status';
import { formatIstDateTime } from '@/lib/consult/time';
import type { StaffFollowUpQuery } from '@/lib/consult/types';
import { cn } from '@/lib/utils';

type Tab = 'OPEN' | 'RESOLVED';

function QueryCard({ q, onSaved }: { q: StaffFollowUpQuery; onSaved: () => void }) {
    const [reply, setReply] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    async function save(resolve: boolean) {
        if (!reply.trim() && !resolve) return setProblem('Write a reply first.');
        setBusy(true);
        setProblem(null);
        try {
            await manager.replyToFollowUpQuery(q.id, { ...(reply.trim() ? { reply: reply.trim() } : {}), resolve });
            toast.success(resolve ? 'Query resolved' : 'Reply sent');
            setReply('');
            onSaved();
        } catch (e) {
            setProblem(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    return (
        <article className="space-y-3 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <p className="font-semibold text-gray-900">{q.patientName} <span className="font-normal text-gray-500">· booked by {q.booker.name || 'customer'} ({q.booker.mobile})</span></p>
                    <p className="text-sm text-gray-600">{q.doctor.name} · visit {formatIstDateTime(q.visit.startsAt)}</p>
                </div>
                <p className="text-xs text-gray-500">Raised {formatIstDateTime(q.createdAt)}</p>
            </div>
            <ul className="space-y-1 text-sm">
                {q.followUps.map((f) => (
                    <li key={f.consultationId} className={cn(f.doctorMissed && 'font-semibold text-red-700')}>
                        Follow-up {formatIstDateTime(f.startsAt)}: {f.doctorMissed ? 'doctor missed it' : statusInfo(f.status).label}
                    </li>
                ))}
            </ul>
            <p className="whitespace-pre-line rounded-xl bg-gray-50 p-3 text-sm text-gray-900">{q.message}</p>
            {q.reply && (
                <div className="rounded-xl bg-blue-50 p-3 text-sm">
                    <p className="text-xs font-semibold text-gray-500">Our reply{q.repliedAt ? ` · ${formatIstDateTime(q.repliedAt)}` : ''}</p>
                    <p className="mt-1 whitespace-pre-line text-gray-900">{q.reply}</p>
                </div>
            )}
            {q.status === 'OPEN' ? (
                <div className="space-y-2">
                    <label className="block text-sm font-medium text-gray-700" htmlFor={`reply-${q.id}`}>{q.reply ? 'Another reply (replaces the last one)' : 'Reply to the customer'}</label>
                    <textarea id={`reply-${q.id}`} rows={3} maxLength={1000} value={reply} onChange={(e) => setReply(e.target.value)} className={inputCls} />
                    {problem && <Notice tone="danger">{problem}</Notice>}
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" loading={busy} onClick={() => void save(false)}>Send reply</Button>
                        <Button size="sm" loading={busy} onClick={() => void save(true)}>{reply.trim() ? 'Send and resolve' : 'Resolve'}</Button>
                    </div>
                </div>
            ) : (
                <p className="text-sm text-gray-500">Resolved {q.resolvedAt ? formatIstDateTime(q.resolvedAt) : ''}</p>
            )}
        </article>
    );
}

export function FollowUpQueries() {
    const [tab, setTab] = useState<Tab>('OPEN');
    const list = useApi(() => manager.followUpQueries(tab), [tab]);
    return (
        <div>
            <PageHeader title="Follow-up queries" subtitle="Customers whose doctor missed their free follow-up and its rebook. Your reply shows on their booking page." />
            <div className="mb-4 flex gap-2" role="tablist">
                {(['OPEN', 'RESOLVED'] as const).map((t) => (
                    <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                        className={cn('rounded-full px-4 py-1.5 text-sm font-medium', tab === t ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700')}>
                        {t === 'OPEN' ? `Open${list.data && tab === 'OPEN' ? ` (${list.data.openCount})` : ''}` : 'Resolved'}
                    </button>
                ))}
            </div>
            {list.loading && <LoadingBlock />}
            {!list.loading && list.error && <ErrorState message={list.error} onRetry={list.refetch} />}
            {!list.loading && list.data && list.data.items.length === 0 && (
                <EmptyState title={tab === 'OPEN' ? 'No open queries' : 'No resolved queries yet'} body="Queries appear when a doctor misses a free follow-up twice." />
            )}
            {tab === 'OPEN' && list.data && list.data.openCount > list.data.items.length && (
                <Notice tone="warning" className="mb-4">Showing the oldest {list.data.items.length} of {list.data.openCount} open queries. Resolve these to see the rest.</Notice>
            )}
            <div className="space-y-4">
                {list.data?.items.map((q) => <QueryCard key={q.id} q={q} onSaved={list.refetch} />)}
            </div>
        </div>
    );
}
