'use client';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/admin/consult/shared';
import { CampaignList } from '@/components/admin/campaigns/CampaignList';
import { CampaignSettingsCard } from '@/components/admin/campaigns/CampaignSettingsCard';
import { useApi } from '@/hooks/useApi';
import { campaigns } from '@/lib/campaigns/api';

/** Push campaigns (P14 S2): offers and service updates to app users. Super admins only. */
export default function PushCampaignsPage() {
    const opts = useApi(() => campaigns.options(), []);
    return (
        <div className="mx-auto max-w-[1000px] space-y-6">
            <PageHeader
                title="Push campaigns"
                subtitle="Offers (only to people who switched them on) and service updates, sent to the DocNow app."
                action={
                    <Link href="/super-admin/notifications/new" className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-on-primary hover:bg-primary-hover">
                        <Plus className="h-4 w-4" aria-hidden /> New campaign
                    </Link>
                }
            />
            <CampaignList />
            {opts.data && <CampaignSettingsCard settings={opts.data.settings} onSaved={(s) => opts.setData({ ...opts.data!, settings: s })} />}
        </div>
    );
}
