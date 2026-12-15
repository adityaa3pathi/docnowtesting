/**
 * Feature flags (server: services/featureFlags.ts). A flag that is off hides its feature from
 * everyone but super admins and the flag's testers. Unknown or unreadable flags count as off.
 */
export const FEATURE_KEYS = ['consult', 'push_campaigns', 'medicines'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type Features = Record<FeatureKey, boolean>;

export const ALL_OFF: Features = { consult: false, push_campaigns: false, medicines: false };

/** Keeps only known keys with a real `true`; anything else is off. */
export function parseFeatures(body: unknown): Features {
    const raw = (body as { features?: Record<string, unknown> } | null)?.features ?? {};
    const out = { ...ALL_OFF };
    for (const key of FEATURE_KEYS) out[key] = raw[key] === true;
    return out;
}

export const FEATURE_LABEL: Record<FeatureKey, { title: string; body: string }> = {
    consult: {
        title: 'Doctor consultations',
        body: 'Consult booking, the doctor portal, health records and vitals, medicine reminders, reviews and doctor earnings.',
    },
    push_campaigns: {
        title: 'Push campaigns',
        body: 'Offer and update pushes sent from Notifications. While off, campaigns reach testers only.',
    },
    medicines: {
        title: 'Medicines',
        body: 'Patients send a prescription or ask for a call back to get medicines from DocNow. Requests show on the admin Medicines page either way.',
    },
};
