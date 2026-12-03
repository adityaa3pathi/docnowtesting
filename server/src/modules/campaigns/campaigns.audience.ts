/**
 * P14 campaign audiences: the filter set an admin builds, and the SQL that counts or lists it.
 *
 * Health-data rule (roadmap P14, rule 2): the SQL here reads ONLY "UserMarketingFacts", "PushToken"
 * and "NotificationPreference". Those tables hold account, order and app facts, never what someone
 * tested for, reports, prescriptions, vitals or notes, so no filter can target a health condition.
 * campaigns.audience.test.ts checks the generated SQL against that list of tables.
 *
 * Groups combine with AND; choices inside one group combine with OR.
 */
import { Prisma } from '@prisma/client';
import { z } from 'zod';

export const AGE_BANDS = ['18-29', '30-44', '45-59', '60+'] as const;
export const GENDERS = ['MALE', 'FEMALE', 'OTHER'] as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be YYYY-MM-DD');
const version = z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/, 'Versions look like 1.6.0');

export const audienceSchema = z.object({
    /** Doctors may be picked only for SERVICE messages (checked in validateAudience). */
    role: z.enum(['PATIENTS', 'DOCTORS']).default('PATIENTS'),
    lifecycle: z.object({
        stage: z.enum(['NEW', 'NEVER', 'ONE', 'REPEAT', 'LAPSED']),
        /** NEW: signed up within this many days. */
        newWithinDays: z.number().int().min(1).max(365).optional(),
        /** NEW: and at least this many days ago (presets use 3–30). */
        newAfterDays: z.number().int().min(0).max(364).optional(),
        /** LAPSED: last paid order or consult more than this many days ago. */
        lapsedDays: z.union([z.literal(90), z.literal(180), z.literal(365)]).optional(),
    }).strict().optional(),
    service: z.array(z.enum(['LAB_ONLY', 'CONSULT_ONLY', 'BOTH', 'NEITHER'])).min(1).max(4).optional(),
    checkupDue: z.literal(true).optional(),
    abandonedCart: z.literal(true).optional(),
    walletMinRupees: z.number().int().min(1).max(100_000).optional(),
    promo: z.object({
        used: z.enum(['ANY', 'NEVER']).optional(),
        notUsedCodeIds: z.array(z.string().uuid()).min(1).max(20).optional(),
    }).strict().optional(),
    referral: z.enum(['HAS', 'NEVER']).optional(),
    family: z.enum(['ANY', 'SIXTY_PLUS']).optional(),
    ageBands: z.array(z.enum(AGE_BANDS)).min(1).max(4).optional(),
    genders: z.array(z.enum(GENDERS)).min(1).max(3).optional(),
    cities: z.array(z.string().trim().min(1).max(80)).min(1).max(50).optional(),
    /** Six digits for one pincode, 2–5 digits for a prefix. */
    pincodes: z.array(z.string().regex(/^\d{2,6}$/, 'Pincodes are 6 digits, prefixes 2–5')).min(1).max(500).optional(),
    source: z.object({
        camp: z.boolean().optional(),
        campIds: z.array(z.string().uuid()).min(1).max(20).optional(),
        manager: z.boolean().optional(),
        referral: z.boolean().optional(),
    }).strict().optional(),
    app: z.object({
        platforms: z.array(z.enum(['ios', 'android'])).min(1).max(2).optional(),
        minVersion: version.optional(),
        openedWithinDays: z.number().int().min(1).max(365).optional(),
    }).strict().optional(),
    signedUp: z.object({ from: day.optional(), to: day.optional() }).strict().optional(),
    /** A hand-picked list of existing users' mobiles (test sends, a small group). */
    mobiles: z.array(z.string().trim().regex(/^(\+?91)?[6-9]\d{9}$/, 'Mobiles are 10-digit Indian numbers')).min(1).max(1000).optional(),
    /** On by default: a fresh discount right after paying full price brings complaints. */
    excludeRecentPayers: z.boolean().default(true),
}).strict();

export type Audience = z.infer<typeof audienceSchema>;
export type CampaignKind = 'PROMOTIONAL' | 'SERVICE';

export class AudienceError extends Error {
    status = 400;
}

/** Rules that depend on the kind of message. Throws AudienceError with a sentence for the admin. */
export function validateAudience(kind: CampaignKind, a: Audience): Audience {
    if (a.role === 'DOCTORS' && kind !== 'SERVICE') throw new AudienceError('Doctors can get service updates only, not offers');
    if (kind === 'SERVICE' && (a.ageBands || a.genders)) throw new AudienceError('Age and gender filters are for offers only');
    if (a.lifecycle?.stage === 'NEW' && !a.lifecycle.newWithinDays) throw new AudienceError('Say how recently new people signed up');
    if (a.lifecycle?.stage === 'LAPSED' && !a.lifecycle.lapsedDays) throw new AudienceError('Pick 90, 180 or 365 days for lapsed');
    const n = a.lifecycle;
    if (n?.newAfterDays !== undefined && n.newWithinDays !== undefined && n.newAfterDays >= n.newWithinDays) {
        throw new AudienceError('"Signed up at least" must be fewer days than "within"');
    }
    if (a.promo && !a.promo.used && !a.promo.notUsedCodeIds) throw new AudienceError('Pick a promo filter or remove it');
    if (a.source && !a.source.camp && !a.source.campIds && !a.source.manager && !a.source.referral) throw new AudienceError('Pick where people came from or remove it');
    if (a.signedUp?.from && a.signedUp.to && a.signedUp.from > a.signedUp.to) throw new AudienceError('Sign-up "from" is after "to"');
    return a;
}

/** "1.6.0" → 1006000, so versions compare as numbers in SQL. */
export function versionCode(v: string | null | undefined): number | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})/.exec(v ?? '');
    return m ? Number(m[1]) * 1_000_000 + Number(m[2]) * 1_000 + Number(m[3]) : null;
}

const DAY_MS = 86_400_000;
const ago = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
/** Start of an IST calendar day, as a UTC instant. */
const istStart = (d: string) => new Date(`${d}T00:00:00+05:30`);
/** Drops a +91/91 prefix only when ten digits follow it (9123456789 is already a mobile). */
export const mobile10 = (m: string) => m.replace(/^(\+?91)(?=\d{10}$)/, '');

/**
 * A Date as a UTC `timestamp`, the way Prisma stores DateTime. A bare Date parameter is sent as
 * `timestamptz` and compared through the session time zone, which is 5.5 h off on an IST server.
 */
export const ts = (d: Date) => Prisma.sql`(${d}::timestamptz AT TIME ZONE 'UTC')`;

const and = (parts: Prisma.Sql[]) => (parts.length ? Prisma.join(parts, ' AND ') : Prisma.sql`TRUE`);
const or = (parts: Prisma.Sql[]) => Prisma.sql`(${Prisma.join(parts, ' OR ')})`;

/** WHERE conditions on the facts row `f`. */
export function factsWhere(kind: CampaignKind, a: Audience, now: Date): Prisma.Sql {
    const w: Prisma.Sql[] = [Prisma.sql`f."active"`];
    // Staff never get campaigns; doctors only service updates (validateAudience).
    w.push(a.role === 'DOCTORS' ? Prisma.sql`f."role" = 'DOCTOR'` : Prisma.sql`f."role" = 'USER'`);

    const l = a.lifecycle;
    if (l) {
        const none = Prisma.sql`f."paidLabOrders" = 0 AND f."paidConsults" = 0`;
        if (l.stage === 'NEW') {
            w.push(Prisma.sql`(${none} AND f."signedUpAt" >= ${ts(ago(now, l.newWithinDays!))})`);
            if (l.newAfterDays) w.push(Prisma.sql`f."signedUpAt" <= ${ts(ago(now, l.newAfterDays))}`);
        }
        if (l.stage === 'NEVER') w.push(Prisma.sql`(${none})`);
        // ONE and REPEAT count lab orders only (roadmap: "exactly 1 paid lab order"); consults are the Service filter.
        if (l.stage === 'ONE') w.push(Prisma.sql`f."paidLabOrders" = 1`);
        if (l.stage === 'REPEAT') w.push(Prisma.sql`f."paidLabOrders" >= 2`);
        if (l.stage === 'LAPSED') w.push(Prisma.sql`f."lastPaidAt" < ${ts(ago(now, l.lapsedDays!))}`);
    }
    if (a.service) {
        const lab = Prisma.sql`f."paidLabOrders" > 0`;
        const con = Prisma.sql`f."paidConsults" > 0`;
        const pick = {
            LAB_ONLY: Prisma.sql`(${lab} AND NOT ${con})`,
            CONSULT_ONLY: Prisma.sql`(${con} AND NOT ${lab})`,
            BOTH: Prisma.sql`(${lab} AND ${con})`,
            NEITHER: Prisma.sql`(NOT ${lab} AND NOT ${con})`,
        };
        w.push(or(a.service.map((s) => pick[s])));
    }
    if (a.checkupDue) w.push(Prisma.sql`f."lastPackageAt" BETWEEN ${ts(ago(now, 396))} AND ${ts(ago(now, 335))}`);
    if (a.abandonedCart) {
        w.push(Prisma.sql`(f."cartItems" > 0 AND f."cartActiveAt" BETWEEN ${ts(ago(now, 7))} AND ${ts(new Date(now.getTime() - 2 * 3600_000))}
            AND (f."lastPaidAt" IS NULL OR f."lastPaidAt" < f."cartActiveAt"))`);
    }
    if (a.walletMinRupees) w.push(Prisma.sql`f."walletPaise" >= ${a.walletMinRupees * 100}`);
    if (a.promo?.used === 'ANY') w.push(Prisma.sql`cardinality(f."promoCodeIds") > 0`);
    if (a.promo?.used === 'NEVER') w.push(Prisma.sql`cardinality(f."promoCodeIds") = 0`);
    if (a.promo?.notUsedCodeIds) w.push(Prisma.sql`NOT (f."promoCodeIds" && ${a.promo.notUsedCodeIds}::text[])`);
    if (a.referral) w.push(a.referral === 'HAS' ? Prisma.sql`f."hasReferred"` : Prisma.sql`NOT f."hasReferred"`);
    if (a.family) w.push(a.family === 'ANY' ? Prisma.sql`f."familyCount" > 0` : Prisma.sql`f."hasFamily60"`);
    if (a.ageBands) w.push(Prisma.sql`f."ageBand" = ANY(${a.ageBands}::text[])`);
    if (a.genders) w.push(Prisma.sql`f."gender" = ANY(${a.genders}::text[])`);
    if (a.cities || a.pincodes) {
        const where: Prisma.Sql[] = [];
        if (a.cities) where.push(Prisma.sql`lower(f."city") = ANY(${a.cities.map((c) => c.toLowerCase())}::text[])`);
        if (a.pincodes) {
            const full = a.pincodes.filter((p) => p.length === 6);
            const prefixes = a.pincodes.filter((p) => p.length < 6).map((p) => `${p}%`);
            if (full.length) where.push(Prisma.sql`f."pincode" = ANY(${full}::text[])`);
            if (prefixes.length) where.push(Prisma.sql`f."pincode" LIKE ANY(${prefixes}::text[])`);
        }
        w.push(or(where));
    }
    if (a.source) {
        const from: Prisma.Sql[] = [];
        if (a.source.campIds) from.push(Prisma.sql`f."campIds" && ${a.source.campIds}::text[]`);
        else if (a.source.camp) from.push(Prisma.sql`cardinality(f."campIds") > 0`);
        if (a.source.manager) from.push(Prisma.sql`f."fromManager"`);
        if (a.source.referral) from.push(Prisma.sql`f."referredSignup"`);
        w.push(or(from));
    }
    if (a.signedUp?.from) w.push(Prisma.sql`f."signedUpAt" >= ${ts(istStart(a.signedUp.from))}`);
    if (a.signedUp?.to) w.push(Prisma.sql`f."signedUpAt" < ${ts(new Date(istStart(a.signedUp.to).getTime() + DAY_MS))}`);
    if (a.mobiles) w.push(Prisma.sql`f."mobile" = ANY(${[...new Set(a.mobiles.map(mobile10))]}::text[])`);
    if (a.excludeRecentPayers && kind === 'PROMOTIONAL') w.push(Prisma.sql`(f."lastPaidAt" IS NULL OR f."lastPaidAt" < ${ts(ago(now, 7))})`);
    return and(w);
}

/** A phone of this user that a campaign can reach: an app version that knows the campaign channels. */
export function tokenWhere(a: Audience, minAppCode: number, now: Date, userCol: Prisma.Sql = Prisma.sql`f."userId"`): Prisma.Sql {
    const w: Prisma.Sql[] = [Prisma.sql`t."userId" = ${userCol}`, Prisma.sql`t."appVersionCode" >= ${Math.max(minAppCode, versionCode(a.app?.minVersion) ?? 0)}`];
    if (a.app?.platforms) w.push(Prisma.sql`t."platform" = ANY(${a.app.platforms}::text[])`);
    if (a.app?.openedWithinDays) w.push(Prisma.sql`t."lastSeenAt" >= ${ts(ago(now, a.app.openedWithinDays))}`);
    return Prisma.sql`EXISTS (SELECT 1 FROM "PushToken" t WHERE ${and(w)})`;
}

/** Offers need an explicit yes; service updates go out unless switched off. */
export function consentWhere(kind: CampaignKind, userCol: Prisma.Sql = Prisma.sql`f."userId"`): Prisma.Sql {
    return kind === 'PROMOTIONAL'
        ? Prisma.sql`EXISTS (SELECT 1 FROM "NotificationPreference" p WHERE p."userId" = ${userCol} AND p."promotionalOptIn")`
        : Prisma.sql`NOT EXISTS (SELECT 1 FROM "NotificationPreference" p WHERE p."userId" = ${userCol} AND NOT p."updatesOn")`;
}

export type AudienceQueryOptions = { kind: CampaignKind; audience: Audience; minAppCode: number; now: Date };

/** "12,400 match · 7,900 have the app · 3,100 accept offers": the last number is who gets it. */
export function countSql({ kind, audience, minAppCode, now }: AudienceQueryOptions): Prisma.Sql {
    const app = tokenWhere(audience, minAppCode, now);
    return Prisma.sql`SELECT count(*)::int AS "matching",
            count(*) FILTER (WHERE ${app})::int AS "withApp",
            count(*) FILTER (WHERE ${app} AND ${consentWhere(kind)})::int AS "reachable"
        FROM "UserMarketingFacts" f WHERE ${factsWhere(kind, audience, now)}`;
}

/** The recipients: matching users who have a reachable phone and accept this kind of message. */
export function recipientsSql({ kind, audience, minAppCode, now }: AudienceQueryOptions): Prisma.Sql {
    return Prisma.sql`SELECT f."userId" FROM "UserMarketingFacts" f
        WHERE ${factsWhere(kind, audience, now)} AND ${tokenWhere(audience, minAppCode, now)} AND ${consentWhere(kind)}`;
}
