/**
 * Wraps a section of the app that is behind a feature flag (server layouts). Off for this visitor:
 * Next's real 404 (status 404, nothing crawlable). A lapsed access cookie: refresh once, then ask
 * the server again.
 */
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { serverFeatureAccess } from '@/lib/features.server';
import type { FeatureKey } from '@/lib/features';
import { SessionRetry } from './SessionRetry';

export async function FeatureRoute({ feature, children }: { feature: FeatureKey; children: ReactNode }) {
    const access = await serverFeatureAccess(feature);
    if (access === 'off') notFound();
    if (access === 'refresh') return <SessionRetry />;
    return <>{children}</>;
}
