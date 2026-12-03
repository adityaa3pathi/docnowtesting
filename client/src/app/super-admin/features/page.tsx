'use client';
import { PageHeader } from '@/components/admin/consult/shared';
import { FeatureFlagsPanel } from '@/components/admin/features/FeatureFlagsPanel';

/** Feature flags: dark-launched features, their testers and the change history. */
export default function FeatureFlagsPage() {
    return (
        <div className="mx-auto max-w-[900px] space-y-6">
            <PageHeader title="Feature Flags" subtitle="Switch hidden features on for everyone, or keep them to super admins and testers." />
            <FeatureFlagsPanel />
        </div>
    );
}
