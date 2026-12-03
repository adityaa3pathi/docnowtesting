'use client';
import { use } from 'react';
import { CampaignScreen } from '@/components/admin/campaigns/CampaignScreen';

export default function PushCampaignPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = use(params);
    return <CampaignScreen id={id} />;
}
