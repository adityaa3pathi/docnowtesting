/** P14 push campaigns: the shapes the super-admin API returns (server/src/modules/campaigns). */

export type CampaignKind = 'PROMOTIONAL' | 'SERVICE';
export type CampaignStatus = 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED' | 'FAILED';

export const AGE_BANDS = ['18-29', '30-44', '45-59', '60+'] as const;
export const GENDERS = ['MALE', 'FEMALE', 'OTHER'] as const;
export type LifecycleStage = 'NEW' | 'NEVER' | 'ONE' | 'REPEAT' | 'LAPSED';
export type ServiceUsed = 'LAB_ONLY' | 'CONSULT_ONLY' | 'BOTH' | 'NEITHER';

/** Mirrors the server's audienceSchema. Groups combine with AND, choices inside one group with OR. */
export type Audience = {
    role?: 'PATIENTS' | 'DOCTORS';
    lifecycle?: { stage: LifecycleStage; newWithinDays?: number; newAfterDays?: number; lapsedDays?: 90 | 180 | 365 };
    service?: ServiceUsed[];
    checkupDue?: true;
    abandonedCart?: true;
    walletMinRupees?: number;
    promo?: { used?: 'ANY' | 'NEVER'; notUsedCodeIds?: string[] };
    referral?: 'HAS' | 'NEVER';
    family?: 'ANY' | 'SIXTY_PLUS';
    ageBands?: (typeof AGE_BANDS)[number][];
    genders?: (typeof GENDERS)[number][];
    cities?: string[];
    pincodes?: string[];
    source?: { camp?: boolean; campIds?: string[]; manager?: boolean; referral?: boolean };
    app?: { platforms?: ('ios' | 'android')[]; minVersion?: string; openedWithinDays?: number };
    signedUp?: { from?: string; to?: string };
    mobiles?: string[];
    excludeRecentPayers?: boolean;
};

export type AudienceCount = { matching: number; withApp: number; reachable: number };

export type CampaignStats = {
    queued: number; sent: number; delivered: number; opened: number; failed: number; skipped: number;
    skipReasons: Record<string, number>;
};

export type Campaign = {
    id: string;
    name: string;
    kind: CampaignKind;
    title: string;
    body: string;
    link: string;
    audience: Audience;
    textVersion: number;
    testedVersion: number;
    scheduledFor: string | null;
    expiresAt: string;
    status: CampaignStatus;
    createdById: string;
    sentById: string | null;
    copiedFromId: string | null;
    recipientCount: number | null;
    startedAt: string | null;
    finishedAt: string | null;
    cancelledAt: string | null;
    failure: string | null;
    createdAt: string;
    updatedAt: string;
    stats: CampaignStats;
    /** Detail only: the current text was sent to the admin's phone. */
    tested?: boolean;
};

export type CampaignSettings = { dailyCap: number; weeklyCap: number; quietStart: string; quietEnd: string; minAppVersion: string };

export type CampaignOptions = {
    links: Record<string, string>;
    settings: CampaignSettings;
    cities: { city: string; people: number }[];
    promos: { id: string; code: string; isActive: boolean }[];
    camps: { id: string; name: string; city: string; startDate: string }[];
};

export type SavedAudience = { id: string; name: string; filters: Audience; createdById: string; createdAt: string };

export type CampaignDraft = {
    name: string;
    kind: CampaignKind;
    title: string;
    body: string;
    link: string;
    audience: Audience;
    expiresAt: string;
};

export type ScheduleResult = { campaign: Campaign; count: AudienceCount; startsAt: string };

export type CatalogPick = { partnerCode: string; name: string; type: 'TEST' | 'PROFILE' | 'PACKAGE' | string };
