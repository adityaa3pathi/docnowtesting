/**
 * P14: campaign settings (SystemConfig `push_campaigns`) and the push-link allow-list.
 */
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db';
import { versionCode } from './campaigns.audience';

export const CAMPAIGN_CONFIG_KEY = 'push_campaigns';
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times look like 21:00');

export const campaignSettingsSchema = z.object({
    /** At most this many offers per person per IST day, and per rolling 7 days. */
    dailyCap: z.number().int().min(1).max(5),
    weeklyCap: z.number().int().min(1).max(20),
    /** Offers wait while it is quiet hours in IST (start may be after end: it runs past midnight). */
    quietStart: hhmm,
    quietEnd: hhmm,
    /** Oldest app version with the `offers`/`updates` channels and the campaign links. */
    minAppVersion: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/),
}).strict();
export type CampaignSettings = z.infer<typeof campaignSettingsSchema>;

/** Roadmap P14 rule 5 (owner still to confirm the cap and quiet hours). 1.1.0 = the S3 app release. */
export const DEFAULT_CAMPAIGN_SETTINGS: CampaignSettings = { dailyCap: 1, weeklyCap: 3, quietStart: '21:00', quietEnd: '09:00', minAppVersion: '1.1.0' };

export async function campaignSettings(db: Pick<PrismaClient, 'systemConfig'> = prisma): Promise<CampaignSettings> {
    const row = await db.systemConfig.findUnique({ where: { key: CAMPAIGN_CONFIG_KEY } });
    if (!row) return DEFAULT_CAMPAIGN_SETTINGS;
    try {
        const parsed = campaignSettingsSchema.partial().safeParse(JSON.parse(row.value));
        return { ...DEFAULT_CAMPAIGN_SETTINGS, ...(parsed.success ? parsed.data : {}) };
    } catch {
        return DEFAULT_CAMPAIGN_SETTINGS;
    }
}

export async function saveCampaignSettings(input: unknown, adminId: string, db: Pick<PrismaClient, 'systemConfig'> = prisma) {
    const value = campaignSettingsSchema.parse({ ...(await campaignSettings(db)), ...(input as object) });
    if (value.weeklyCap < value.dailyCap) throw Object.assign(new Error('The weekly cap must be at least the daily cap'), { status: 400 });
    await db.systemConfig.upsert({
        where: { key: CAMPAIGN_CONFIG_KEY },
        update: { value: JSON.stringify(value), updatedBy: adminId },
        create: { key: CAMPAIGN_CONFIG_KEY, value: JSON.stringify(value), updatedBy: adminId },
    });
    return value;
}

export const minAppCode = (s: CampaignSettings) => versionCode(s.minAppVersion) ?? 0;

const IST_OFFSET_MIN = 330;
const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const istMinute = (d: Date) => Math.floor((d.getTime() / 60_000 + IST_OFFSET_MIN) % 1440);

export function inQuietHours(s: Pick<CampaignSettings, 'quietStart' | 'quietEnd'>, now: Date): boolean {
    const m = istMinute(now);
    const a = minutesOf(s.quietStart);
    const b = minutesOf(s.quietEnd);
    if (a === b) return false;
    return a < b ? m >= a && m < b : m >= a || m < b;
}

/** When quiet hours next end (now, if they aren't on). */
export function quietHoursEnd(s: Pick<CampaignSettings, 'quietStart' | 'quietEnd'>, now: Date): Date {
    if (!inQuietHours(s, now)) return now;
    const wait = (minutesOf(s.quietEnd) - istMinute(now) + 1440) % 1440;
    const t = new Date(now.getTime() + wait * 60_000);
    t.setUTCSeconds(0, 0);
    return t;
}

/** Start of the IST calendar day `now` falls in. */
export function istDayStart(now: Date): Date {
    const ms = now.getTime() + IST_OFFSET_MIN * 60_000;
    return new Date(ms - (ms % 86_400_000) - IST_OFFSET_MIN * 60_000);
}

// ─── Links ─────────────────────────────────────────────────────────────────────────────────────

/** Fixed links; tests/<code> and packages/<code> carry a catalog partner code that must exist. */
export const FIXED_LINKS = {
    home: 'Home',
    tests: 'Lab tests',
    consult: 'Consult a doctor',
    'consult/now': 'Consult now',
    wallet: 'Wallet',
    offers: 'Offers',
} as const;

export const linkSchema = z.string().trim().max(80).refine(
    (l) => l in FIXED_LINKS || /^(tests|packages)\/[A-Za-z0-9_-]{1,60}$/.test(l),
    'Pick a link from the list',
);

export class LinkError extends Error {
    status = 400;
}

/** Checks a catalog link points at an item people can open; returns its label. */
export async function checkLink(link: string, db: Pick<PrismaClient, 'catalogItem'> = prisma): Promise<string> {
    if (link in FIXED_LINKS) return FIXED_LINKS[link as keyof typeof FIXED_LINKS];
    const [kind, code] = link.split('/');
    const item = await db.catalogItem.findUnique({ where: { partnerCode: code }, select: { name: true, type: true, isEnabled: true } });
    if (!item || !item.isEnabled) throw new LinkError('That test or package is not on sale');
    if ((kind === 'packages') !== (item.type === 'PACKAGE')) throw new LinkError(kind === 'packages' ? 'That item is not a package' : 'That item is a package: use a package link');
    return item.name;
}

export const linkUrl = (link: string) => `docnow://${link}`;
