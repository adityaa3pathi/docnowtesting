'use client';
/**
 * P14 rule 4: the last step before a campaign goes out. Recounts the audience, shows the number
 * that will be confirmed (the server refuses any other), and above 1,000 people asks for the
 * number to be typed. If the audience moved meanwhile, the server's new count replaces it here.
 */
import { useEffect, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { inputCls } from '@/components/admin/consult/shared';
import { campaigns, changedCount } from '@/lib/campaigns/api';
import { countLine, needsTypedConfirm, TYPED_CONFIRM_ABOVE } from '@/lib/campaigns/audience';
import { formatIst, KIND_LABEL } from '@/lib/campaigns/format';
import type { AudienceCount, Campaign, ScheduleResult } from '@/lib/campaigns/types';
import { errorMessage } from '@/lib/consult/api';

export function SendDialog({ campaign, scheduledFor, open, onOpenChange, onDone }: {
    campaign: Campaign;
    /** ISO instant, or null for "send now". */
    scheduledFor: string | null;
    open: boolean;
    onOpenChange: (o: boolean) => void;
    onDone: (r: ScheduleResult) => void;
}) {
    const [count, setCount] = useState<AudienceCount | null>(null);
    const [counting, setCounting] = useState(false);
    const [typed, setTyped] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);

    useEffect(() => {
        if (!open) return;
        let live = true;
        setCount(null);
        setTyped('');
        setError(null);
        setCounting(true);
        campaigns.count(campaign.kind, campaign.audience)
            .then((c) => { if (live) setCount(c); })
            .catch((e) => { if (live) setError(errorMessage(e)); })
            .finally(() => { if (live) setCounting(false); });
        return () => { live = false; };
    }, [open, campaign.id, campaign.kind, campaign.audience]);

    const reachable = count?.reachable ?? 0;
    const typedOk = !needsTypedConfirm(reachable) || typed.replace(/[,\s]/g, '') === String(reachable);
    const canSend = !!count && reachable > 0 && typedOk && !sending;

    async function send() {
        if (!count) return;
        setSending(true);
        setError(null);
        try {
            const r = await campaigns.schedule(campaign.id, count.reachable, scheduledFor ?? undefined);
            onDone(r);
        } catch (e) {
            const fresh = changedCount(e);
            if (fresh) { setCount(fresh); setTyped(''); }
            setError(errorMessage(e));
        } finally {
            setSending(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={(o) => !sending && onOpenChange(o)}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{scheduledFor ? 'Schedule this campaign?' : 'Send this campaign now?'}</DialogTitle>
                    <DialogDescription>
                        {KIND_LABEL[campaign.kind]} · “{campaign.title}” · {scheduledFor ? formatIst(scheduledFor) : 'now'}
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    {counting && <p className="text-sm text-ink-muted">Counting people…</p>}
                    {count && (
                        <div className="rounded-xl bg-surface-subtle p-3">
                            <p className="text-2xl font-semibold tabular-nums text-ink" data-testid="confirm-count">{reachable.toLocaleString('en-IN')}</p>
                            <p className="text-sm text-ink-muted">{reachable === 1 ? 'person' : 'people'} will get it · {countLine(count, campaign.kind)}</p>
                        </div>
                    )}
                    {count && reachable === 0 && <Notice tone="warning">Nobody can receive this campaign. Widen the audience.</Notice>}
                    {campaign.kind === 'PROMOTIONAL' && <p className="text-xs text-ink-muted">Offers wait for quiet hours to end, and people at their daily or weekly cap are skipped.</p>}
                    {count && needsTypedConfirm(reachable) && (
                        <label className="block text-sm text-ink">
                            More than {TYPED_CONFIRM_ABOVE.toLocaleString('en-IN')} people: type <span className="font-semibold tabular-nums">{reachable}</span> to confirm
                            <input id="confirm-typed" className={inputCls} inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
                        </label>
                    )}
                    {error && <Notice tone="danger">{error}</Notice>}
                    <p className="text-xs text-ink-muted">You can cancel until the last batch goes out.</p>
                    <div className="flex justify-end gap-2">
                        <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={sending}>Back</Button>
                        <Button onClick={send} disabled={!canSend} loading={sending}>
                            {scheduledFor ? `Schedule for ${reachable.toLocaleString('en-IN')}` : `Send to ${reachable.toLocaleString('en-IN')}`}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
