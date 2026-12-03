/** Consult attendance report: behind the consult feature flag, like the API it reads. */
import type { ReactNode } from 'react';
import { FeatureRoute } from '@/components/features/FeatureRoute';

export default function ConsultAttendanceLayout({ children }: { children: ReactNode }) {
    return <FeatureRoute feature="consult">{children}</FeatureRoute>;
}
