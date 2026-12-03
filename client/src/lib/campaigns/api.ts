/** One typed call per P14 super-admin route (`/api/admin/push-campaigns`). */
import api from '@/lib/api';
import type {
    Audience, AudienceCount, Campaign, CampaignDraft, CampaignKind, CampaignOptions, CampaignSettings, CampaignStatus,
    CatalogPick, SavedAudience, ScheduleResult,
} from './types';

const base = '/admin/push-campaigns';

export const campaigns = {
    options: () => api.get<CampaignOptions>(`${base}/options`).then((r) => r.data),
    saveSettings: (s: Partial<CampaignSettings>) => api.put<CampaignSettings>(`${base}/settings`, s).then((r) => r.data),
    count: (kind: CampaignKind, audience: Audience) => api.post<AudienceCount>(`${base}/audience-count`, { kind, audience }).then((r) => r.data),

    list: (q: { status?: CampaignStatus; cursor?: string } = {}) =>
        api.get<{ campaigns: Campaign[]; nextCursor: string | null }>(base, { params: q }).then((r) => r.data),
    get: (id: string) => api.get<Campaign>(`${base}/${id}`).then((r) => r.data),
    create: (d: CampaignDraft) => api.post<Campaign>(base, d).then((r) => r.data),
    update: (id: string, d: Partial<CampaignDraft>) => api.put<Campaign>(`${base}/${id}`, d).then((r) => r.data),
    remove: (id: string) => api.delete(`${base}/${id}`).then(() => undefined),
    test: (id: string) => api.post<{ phones: number }>(`${base}/${id}/test`).then((r) => r.data),
    /** No `scheduledFor` = send now. `confirmCount` must be the reachable count the admin was shown. */
    schedule: (id: string, confirmCount: number, scheduledFor?: string) =>
        api.post<ScheduleResult>(`${base}/${id}/schedule`, { confirmCount, ...(scheduledFor ? { scheduledFor } : {}) }).then((r) => r.data),
    cancel: (id: string) => api.post<{ stopped: number; wasSending: boolean }>(`${base}/${id}/cancel`).then((r) => r.data),
    copy: (id: string) => api.post<Campaign>(`${base}/${id}/copy`).then((r) => r.data),

    audiences: () => api.get<{ audiences: SavedAudience[] }>(`${base}/audiences`).then((r) => r.data.audiences),
    saveAudience: (name: string, filters: Audience) => api.post<SavedAudience>(`${base}/audiences`, { name, filters }).then((r) => r.data),
    deleteAudience: (id: string) => api.delete(`${base}/audiences/${id}`).then(() => undefined),

    /**
     * Items on sale for the link picker (the admin catalog list). Packages, or tests and profiles:
     * each type is asked for separately, so packages can't crowd tests out of the first page.
     */
    searchCatalog: async (search: string, kind: 'tests' | 'packages'): Promise<CatalogPick[]> => {
        const types = kind === 'packages' ? ['PACKAGE'] : ['TEST', 'PROFILE'];
        const pages = await Promise.all(types.map((type) =>
            api.get<{ items: CatalogPick[] }>('/admin/catalog', { params: { search, type, enabled: 'true', limit: 8 } }).then((r) => r.data.items)));
        return pages.flat().map((i) => ({ partnerCode: i.partnerCode, name: i.name, type: i.type }))
            .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
    },
};

/** The server's new count when a schedule is refused because the audience changed (409). */
export function changedCount(e: unknown): AudienceCount | null {
    const c = (e as { response?: { data?: { count?: AudienceCount } } })?.response?.data?.count;
    return c && typeof c.reachable === 'number' ? c : null;
}
