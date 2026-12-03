/** Super-admin feature-flag API (server: routes/features.ts, /api/admin/features). */
import api from '@/lib/api';
import type { FeatureKey } from '@/lib/features';

export type FlagTester = { userId: string; name: string | null; mobile: string; role: string; addedAt: string };
export type AdminFlag = {
    key: FeatureKey;
    enabled: boolean;
    description: string | null;
    updatedAt: string | null;
    updatedBy: { id: string; name: string | null } | null;
    testers: FlagTester[];
};
export type FlagAuditRow = {
    id: string;
    flagKey: string;
    action: 'ENABLED' | 'DISABLED' | 'TESTER_ADDED' | 'TESTER_REMOVED' | string;
    createdAt: string;
    actor: { id: string; name: string | null };
    target: { id: string; name: string | null; mobile: string | null } | null;
};

export const featureAdmin = {
    load: async () => (await api.get<{ flags: AdminFlag[]; audit: FlagAuditRow[] }>('/admin/features')).data,
    setEnabled: async (key: FeatureKey, enabled: boolean) => (await api.put<{ changed: boolean; flags: AdminFlag[] }>(`/admin/features/${key}`, { enabled })).data,
    addTester: async (key: FeatureKey, mobile: string) => (await api.post<{ flags: AdminFlag[] }>(`/admin/features/${key}/testers`, { mobile })).data,
    removeTester: async (key: FeatureKey, userId: string) => (await api.delete<{ flags: AdminFlag[] }>(`/admin/features/${key}/testers/${encodeURIComponent(userId)}`)).data,
};

export function auditLine(r: FlagAuditRow): string {
    const who = r.target ? r.target.name ?? r.target.mobile ?? 'an account' : '';
    switch (r.action) {
        case 'ENABLED': return 'Switched ON for everyone';
        case 'DISABLED': return 'Switched OFF (testers only)';
        case 'TESTER_ADDED': return `Added tester ${who}`.trim();
        case 'TESTER_REMOVED': return `Removed tester ${who}`.trim();
        default: return r.action;
    }
}
