/** Doctor portal: behind the consult feature flag (server-side, so it 404s before any HTML). */
import type { ReactNode } from 'react';
import { FeatureRoute } from '@/components/features/FeatureRoute';
import { DoctorShell } from './DoctorShell';

export default function DoctorLayout({ children }: { children: ReactNode }) {
    return (
        <FeatureRoute feature="consult">
            <DoctorShell>{children}</DoctorShell>
        </FeatureRoute>
    );
}
