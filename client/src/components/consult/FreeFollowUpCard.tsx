'use client';
/**
 * Free follow-up on the booking page (booker only): book the free visit within 7 days, or the
 * one free rebook after the doctor missed it; once the doctor has missed that too (or 30 days
 * passed), a query to our team and its answer.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Gift, MessageSquareWarning } from 'lucide-react';
import { Button, Card, Notice } from '@/components/ui';
import { consult, errorMessage } from '@/lib/consult/api';
import { freeFollowUpHref, freeFollowUpText, QUERY_MAX, queryProblem } from '@/lib/consult/freeFollowUp';
import { formatIstDateTime } from '@/lib/consult/time';
import type { FreeFollowUp } from '@/lib/consult/types';

interface Props {
    freeFollowUp: FreeFollowUp;
    doctorName: string;
    /** The booking this page shows; a BOOKED card on the booked follow-up itself is left out. */
    bookingId: string;
    /** After a query is sent: reload the booking. */
    onChange: () => void;
}

const btn = 'inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function FreeFollowUpCard({ freeFollowUp: f, doctorName, bookingId, onChange }: Props) {
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const text = freeFollowUpText(f, doctorName);
    if (!text) return null;
    if (f.state === 'BOOKED' && f.booked.consultationId === bookingId) return null;

    async function send() {
        const bad = queryProblem(message);
        if (bad) return setProblem(bad);
        setBusy(true);
        setProblem(null);
        try {
            await consult.raiseFollowUpQuery(bookingId, message.trim());
            onChange();
        } catch (e) {
            setProblem(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    if (f.state === 'QUERY') {
        const q = f.query;
        return (
            <Card id="free-follow-up" className="space-y-3 p-5" aria-label="Follow-up query">
                <h2 className="flex items-center gap-2 text-base font-bold text-ink"><MessageSquareWarning className="h-5 w-5 text-warning" aria-hidden /> {q ? 'Your query' : text.title}</h2>
                {!q && <p className="text-sm text-ink-muted">{text.body}</p>}
                {q ? (
                    <div className="space-y-2 text-sm">
                        <p className="whitespace-pre-line rounded-xl bg-surface-subtle p-3 text-ink">{q.message}</p>
                        <p className="text-ink-muted">Sent {formatIstDateTime(q.createdAt)} · {q.status === 'RESOLVED' ? 'Resolved' : 'Our team is looking into it'}</p>
                        {q.reply && (
                            <div className="rounded-xl bg-primary-soft p-3">
                                <p className="text-xs font-semibold text-ink-muted">DocNow team{q.repliedAt ? ` · ${formatIstDateTime(q.repliedAt)}` : ''}</p>
                                <p className="mt-1 whitespace-pre-line text-ink">{q.reply}</p>
                            </div>
                        )}
                    </div>
                ) : (
                    <>
                        <label className="block text-sm font-semibold text-ink" htmlFor="follow-up-query">What happened?</label>
                        <textarea id="follow-up-query" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={QUERY_MAX} rows={4}
                            className="w-full rounded-xl border border-border bg-surface p-3 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            placeholder="For example: the doctor did not join either follow-up." />
                        {problem && <Notice tone="danger">{problem}</Notice>}
                        <Button onClick={() => void send()} loading={busy}>Send query</Button>
                    </>
                )}
            </Card>
        );
    }

    return (
        <Card id="free-follow-up" className="space-y-2 p-5" aria-label="Free follow-up">
            <h2 className="flex items-center gap-2 text-base font-bold text-ink"><Gift className="h-5 w-5 text-primary" aria-hidden /> {text.title}</h2>
            {f.state === 'BOOKED' ? (
                <p className="text-sm text-ink-muted">
                    {formatIstDateTime(f.booked.startsAt)}.{' '}
                    <Link href={`/consult/booking/${f.booked.consultationId}`} className="font-semibold text-primary underline">See booking</Link>
                </p>
            ) : (
                <>
                    <p className="text-sm text-ink-muted">{text.body}</p>
                    {f.state === 'AVAILABLE' && <Link href={freeFollowUpHref(f)} className={btn}>Book free follow-up</Link>}
                </>
            )}
        </Card>
    );
}
