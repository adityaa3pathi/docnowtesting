/** Consult pages: behind the consult feature flag (server-side, so they 404 before any HTML). */
import type { ReactNode } from 'react';
import { FeatureRoute } from '@/components/features/FeatureRoute';

export default function ConsultLayout({ children }: { children: ReactNode }) {
    return <FeatureRoute feature="consult">{children}</FeatureRoute>;
}
