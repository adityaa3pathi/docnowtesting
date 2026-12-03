'use client';
/** P14: how the push looks on an iPhone and an Android lock screen, with the cut-off shown. */
import { cut, PREVIEW_LIMITS } from '@/lib/campaigns/format';
import type { CampaignKind } from '@/lib/campaigns/types';
import { cn } from '@/lib/utils';

function Phone({ os, title, body, kind }: { os: 'ios' | 'android'; title: string; body: string; kind: CampaignKind }) {
    const lim = PREVIEW_LIMITS[os];
    const t = cut(title || 'Title', lim.title);
    const b = cut(body || 'Your message', lim.body);
    const truncated = t.cut || b.cut;
    return (
        <figure className="min-w-0 flex-1">
            <div className={cn('rounded-2xl p-3 shadow-sm', os === 'ios' ? 'bg-surface-muted' : 'bg-surface-subtle border border-border')}>
                <div className="flex items-center gap-2 text-[11px] text-ink-muted">
                    <span className="inline-block h-4 w-4 rounded bg-primary" aria-hidden />
                    <span className="font-medium uppercase tracking-wide">DocNow</span>
                    {os === 'android' && <span>· {kind === 'PROMOTIONAL' ? 'Offers' : 'Updates'}</span>}
                    <span className="ml-auto">now</span>
                </div>
                <p className={cn('mt-1 text-sm font-semibold text-ink', !title && 'text-ink-muted')} data-testid={`preview-${os}-title`}>{t.shown}</p>
                <p className={cn('text-sm text-ink', !body && 'text-ink-muted')} data-testid={`preview-${os}-body`}>{b.shown}</p>
            </div>
            <figcaption className="mt-1 text-xs text-ink-muted">
                {os === 'ios' ? 'iPhone' : 'Android (collapsed)'}
                {truncated && <span className="text-warning-ink"> · cut off: put the point first</span>}
            </figcaption>
        </figure>
    );
}

export function LockScreenPreview({ title, body, kind }: { title: string; body: string; kind: CampaignKind }) {
    return (
        <div>
            <p className="mb-2 text-sm font-medium text-ink">Lock-screen preview</p>
            <div className="flex flex-col gap-3 sm:flex-row">
                <Phone os="ios" title={title} body={body} kind={kind} />
                <Phone os="android" title={title} body={body} kind={kind} />
            </div>
            <p className="mt-1 text-xs text-ink-muted">About how much shows; the real cut-off depends on the phone and font size.</p>
        </div>
    );
}
