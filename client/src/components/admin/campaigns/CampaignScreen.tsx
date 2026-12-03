'use client';
/** P14 S2: one campaign. A draft (or a new one) opens in the composer; anything else shows its results. */
import { useCallback } from 'react';
import { Badge, ErrorState } from '@/components/ui';
import { LoadingBlock } from '@/components/consult/States';
import { PageHeader } from '@/components/admin/consult/shared';
import { useApi } from '@/hooks/useApi';
import { campaigns } from '@/lib/campaigns/api';
import type { Campaign } from '@/lib/campaigns/types';
import { CampaignComposer } from './CampaignComposer';
import { CampaignDetail } from './CampaignDetail';

const back = { href: '/super-admin/notifications', label: 'Push campaigns' };

export function CampaignScreen({ id }: { id?: string }) {
    const opts = useApi(() => campaigns.options(), []);
    const camp = useApi<Campaign | null>(() => (id ? campaigns.get(id) : Promise.resolve(null)), [id]);
    const setCampaign = camp.setData;
    const onChange = useCallback((c: Campaign) => setCampaign(c), [setCampaign]);

    const error = opts.error ?? camp.error;
    if (error) return <ErrorState message={error} onRetry={() => { void opts.refetch(); void camp.refetch(); }} />;
    if (!opts.data || (id && !camp.data)) return <LoadingBlock label="Loading" />;

    const c = camp.data;
    if (!c || c.status === 'DRAFT') {
        return (
            <div className="mx-auto max-w-[1000px]">
                <PageHeader back={back} title={c ? c.name : 'New campaign'} subtitle="Write it, pick who gets it, test it on your phone, then send." />
                <CampaignComposer key={c?.id ?? 'new'} initial={c ?? undefined} options={opts.data} onScheduled={onChange} />
            </div>
        );
    }
    return (
        <div className="mx-auto max-w-[1000px]">
            <PageHeader back={back} title={c.name} action={c.copiedFromId ? <Badge tone="muted">Copy</Badge> : undefined} />
            <CampaignDetail campaign={c} options={opts.data} onChange={onChange} />
        </div>
    );
}
