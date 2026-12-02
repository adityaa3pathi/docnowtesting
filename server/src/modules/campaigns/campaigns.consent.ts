/**
 * P14: a person's switches for campaign pushes. Offers are opt-in, off by default (Apple 4.5.4,
 * DPDP Act consent for marketing); service updates are on unless switched off. Every change is
 * kept in "NotificationConsentEvent" (append-only) as proof of what the person agreed to and when.
 */
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db';

export const consentSchema = z.object({
    offers: z.boolean().optional(),
    updates: z.boolean().optional(),
    /** The screen or prompt the person answered, e.g. "profile" or "after-first-order". */
    source: z.string().trim().regex(/^[a-z0-9-]{1,40}$/, 'Unknown source'),
    appVersion: z.string().trim().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/).optional(),
}).strict().refine((v) => v.offers !== undefined || v.updates !== undefined, 'Nothing to change');

export type ConsentView = { offers: boolean; updates: boolean; offersSince: string | null };

export async function getConsent(userId: string, db: Pick<PrismaClient, 'notificationPreference'> = prisma): Promise<ConsentView> {
    const p = await db.notificationPreference.findUnique({ where: { userId }, select: { promotionalOptIn: true, updatesOn: true, optInAt: true } });
    return { offers: p?.promotionalOptIn ?? false, updates: p?.updatesOn ?? true, offersSince: p?.promotionalOptIn && p.optInAt ? p.optInAt.toISOString() : null };
}

export async function saveConsent(userId: string, input: z.infer<typeof consentSchema>, now = new Date(), db: PrismaClient = prisma): Promise<ConsentView> {
    await db.$transaction(async (tx) => {
        const before = await getConsent(userId, tx);
        const source = input.appVersion ? `${input.source}@${input.appVersion}` : input.source;
        const data: { promotionalOptIn?: boolean; optInAt?: Date | null; optInSource?: string | null; updatesOn?: boolean } = {};
        const events: { userId: string; topic: string; value: boolean; source: string; appVersion: string | null }[] = [];
        if (input.offers !== undefined && input.offers !== before.offers) {
            Object.assign(data, input.offers ? { promotionalOptIn: true, optInAt: now, optInSource: source } : { promotionalOptIn: false, optInAt: null, optInSource: null });
            events.push({ userId, topic: 'OFFERS', value: input.offers, source: input.source, appVersion: input.appVersion ?? null });
        }
        if (input.updates !== undefined && input.updates !== before.updates) {
            data.updatesOn = input.updates;
            events.push({ userId, topic: 'UPDATES', value: input.updates, source: input.source, appVersion: input.appVersion ?? null });
        }
        if (!events.length) return;
        await tx.notificationPreference.upsert({ where: { userId }, update: data, create: { userId, ...data } });
        await tx.notificationConsentEvent.createMany({ data: events.map((e) => ({ ...e, createdAt: now })) });
    });
    return getConsent(userId, db);
}
