'use client';
import { PageHeader } from '@/components/admin/consult/shared';
import { PayoutsOverview } from '@/components/admin/consult/payouts/PayoutsOverview';
import { SettlementSettingsCard } from '@/components/admin/consult/payouts/SettlementSettingsCard';

/** Doctor Payouts (P13): what DocNow owes each consult doctor per IST month. Not the lab Settlement Report. */
export default function ConsultPayoutsPage() {
    return (
        <div className="mx-auto max-w-[1000px] space-y-6">
            <PageHeader title="Doctor Payouts" subtitle="What DocNow owes each consult doctor, month by month: close months, record transfers, adjust, and set contracts." />
            <PayoutsOverview />
            <SettlementSettingsCard />
        </div>
    );
}
