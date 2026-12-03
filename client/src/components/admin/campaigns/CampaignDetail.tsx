'use client';
/** P14 S2 campaign detail: the funnel (queued → sent → delivered → opened), skip reasons, Cancel and Copy. */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { Badge, Button, Notice } from '@/components/ui';
import { campaigns } from '@/lib/campaigns/api';
import { describeAudience } from '@/lib/campaigns/audience';
import {
    KIND_LABEL, SKIP_REASON_LABEL, STATUS_LABEL, cancellable, deliveryRate, formatIst, isLive, linkLabel, openRate,
} from '@/lib/campaigns/format';
import type { Campaign, CampaignOptions } from '@/lib/campaigns/types';
import { errorMessage } from '@/lib/consult/api';
import { LockScreenPreview } from './LockScreenPreview';

const n = (x: number) => x.toLocaleString('en-IN');

function Step({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
    return (
        <div className="rounded-xl bg-surface-subtle px-4 py-3">
            <p className="text-xs font-medium text-ink-muted">{label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums text-ink">{typeof value === 'number' ? n(value) : value}</p>
            {sub && <p className="text-xs text-ink-muted">{sub}</p>}
        </div>
    );
}

export function CampaignDetail({ campaign, options, onChange }: { campaign: Campaign; options: CampaignOptions; onChange: (c: Campaign) => void }) {
    const router = useRouter();
    const [busy, setBusy] = useState<'cancel' | 'copy' | null>(null);
    const c = campaign;
    const s = c.stats;
    const status = STATUS_LABEL[c.status];
    const snapshot = c.recipientCount ?? s.queued + s.sent + s.failed + s.skipped;

    // While it is scheduled or sending, the counts move: refresh every 15 s.
    useEffect(() => {
        if (!isLive(c.status)) return;
        const t = setInterval(() => { campaigns.get(c.id).then(onChange).catch(() => undefined); }, 15_000);
        return () => clearInterval(t);
    }, [c.id, c.status, onChange]);

    async function cancel() {
        if (!window.confirm(c.status === 'SENDING' ? 'Stop sending? People who already got it keep it.' : 'Cancel this scheduled campaign?')) return;
        setBusy('cancel');
        try {
            const r = await campaigns.cancel(c.id);
            toast.success(r.wasSending ? `Stopped. ${n(r.stopped)} people will not get it.` : 'Cancelled');
            onChange(await campaigns.get(c.id));
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setBusy(null);
        }
    }

    async function copy() {
        setBusy('copy');
        try {
            const copied = await campaigns.copy(c.id);
            toast.success('Copied as a new draft');
            router.push(`/super-admin/notifications/${copied.id}`);
        } catch (e) {
            toast.error(errorMessage(e));
            setBusy(null);
        }
    }

    const reasons = Object.entries(s.skipReasons).sort((a, b) => b[1] - a[1]);

    return (
        <div className="space-y-6">
            <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-5">
                <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={status.tone}>{status.label}</Badge>
                    <Badge tone={c.kind === 'PROMOTIONAL' ? 'info' : 'muted'}>{KIND_LABEL[c.kind]}</Badge>
                    <div className="ml-auto flex gap-2">
                        {cancellable(c.status) && <Button variant="danger" size="sm" onClick={cancel} loading={busy === 'cancel'}>{c.status === 'SENDING' ? 'Stop sending' : 'Cancel'}</Button>}
                        <Button variant="secondary" size="sm" onClick={copy} loading={busy === 'copy'}>Make a copy</Button>
                    </div>
                </div>
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                    <div><dt className="text-ink-muted">Scheduled for</dt><dd className="text-ink">{formatIst(c.scheduledFor)}</dd></div>
                    <div><dt className="text-ink-muted">Started</dt><dd className="text-ink">{formatIst(c.startedAt)}</dd></div>
                    <div><dt className="text-ink-muted">{c.status === 'CANCELLED' ? 'Cancelled' : 'Finished'}</dt><dd className="text-ink">{formatIst(c.cancelledAt ?? c.finishedAt)}</dd></div>
                    <div><dt className="text-ink-muted">Expires</dt><dd className="text-ink">{formatIst(c.expiresAt)}</dd></div>
                    <div><dt className="text-ink-muted">Opens</dt><dd className="text-ink">{linkLabel(c.link, options.links)}</dd></div>
                </dl>
                {c.failure && <Notice tone="danger" title="Sending failed">{c.failure}</Notice>}
                {c.status === 'SCHEDULED' && <p className="text-xs text-ink-muted">To change the text or audience: cancel, make a copy, edit the copy.</p>}
            </section>

            <section className="space-y-3 rounded-2xl border border-border bg-surface p-4 sm:p-5">
                <h2 className="text-lg font-semibold text-ink">Results</h2>
                {c.status === 'SCHEDULED' ? (
                    <p className="text-sm text-ink-muted">Nothing sent yet. The audience is counted again when sending starts.</p>
                ) : (
                    <>
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="funnel">
                            <Step label="Queued" value={snapshot} sub={s.queued ? `${n(s.queued)} still waiting` : undefined} />
                            <Step label="Sent" value={s.sent} />
                            <Step label="Delivered" value={s.delivered} sub={deliveryRate(s)} />
                            <Step label="Opened" value={s.opened} sub={`${openRate(s)} open rate`} />
                        </div>
                        <p className="text-xs text-ink-muted">Delivered comes from Expo receipts, read every 15 minutes. Opens are counted when someone taps it.</p>
                        {reasons.length > 0 && (
                            <div>
                                <h3 className="mb-1 text-sm font-semibold text-ink">Not sent ({n(s.skipped + s.failed)})</h3>
                                <ul className="space-y-1 text-sm">
                                    {reasons.map(([r, k]) => (
                                        <li key={r} className="flex justify-between gap-3">
                                            <span className="text-ink">{SKIP_REASON_LABEL[r] ?? r}</span>
                                            <span className="tabular-nums text-ink-muted">{n(k)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </>
                )}
            </section>

            <section className="grid gap-6 rounded-2xl border border-border bg-surface p-4 sm:p-5 lg:grid-cols-2">
                <LockScreenPreview title={c.title} body={c.body} kind={c.kind} />
                <div>
                    <p className="mb-2 text-sm font-medium text-ink">Audience</p>
                    <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
                        {describeAudience(c.audience, options).map((line) => <li key={line}>{line}</li>)}
                    </ul>
                </div>
            </section>
        </div>
    );
}
