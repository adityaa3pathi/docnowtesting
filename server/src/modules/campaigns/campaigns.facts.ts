/**
 * P14: rebuilds "UserMarketingFacts", the only table campaign audiences read (see campaigns.audience.ts).
 *
 * This is the boundary for the health-data rule: it reads the live tables but writes only account,
 * order and app facts. From booking items it keeps the catalog TYPE (package or not), never the test,
 * its name or its category. It reads nothing from reports, prescriptions, notes, vitals or allergies.
 *
 * Paid lab order = paymentStatus PAID/CONFIRMED or collectedAt set (pay on collection).
 * Paid consult = status CONFIRMED, RESCHEDULED, WAITING, IN_PROGRESS, COMPLETED or NO_SHOW_PATIENT.
 * City comes from the pincode via "PincodeCity" (Google, once per pincode), never the typed city text.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../db';
import { ts } from './campaigns.audience';
import { lookupPincodeCity, PincodeCityResult } from '../../utils/geocoding';
import { logger } from '../../utils/logger';

const PAID_LAB = Prisma.sql`(b."paymentStatus" IN ('PAID', 'CONFIRMED') OR b."collectedAt" IS NOT NULL)`;
const PAID_CONSULT = Prisma.sql`c."status" IN ('CONFIRMED', 'RESCHEDULED', 'WAITING', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW_PATIENT')`;
const PAID_AT = Prisma.sql`coalesce(b."paidAt", b."collectedAt", b."createdAt")`;

/** Rebuilds the facts of every user, or only of `userIds` (after a paid order). Returns rows written. */
export async function refreshMarketingFacts(opts: { db?: PrismaClient; userIds?: string[]; now?: Date } = {}): Promise<number> {
    const db = opts.db ?? prisma;
    const now = opts.now ?? new Date();
    // Deleted accounts get no row at all (account deletion also removes it at once).
    const only = opts.userIds ? Prisma.sql`WHERE u."deletedAt" IS NULL AND u."id" = ANY(${opts.userIds}::text[])` : Prisma.sql`WHERE u."deletedAt" IS NULL`;
    const scope = (col: Prisma.Sql) => (opts.userIds ? Prisma.sql`AND ${col} = ANY(${opts.userIds}::text[])` : Prisma.empty);

    const written = await db.$executeRaw`
        WITH lab AS (
            SELECT b."userId", count(*)::int AS n, max(${PAID_AT}) AS last
            FROM "Booking" b WHERE ${PAID_LAB} ${scope(Prisma.sql`b."userId"`)} GROUP BY b."userId"
        ), pkg AS (
            SELECT b."userId", max(${PAID_AT}) AS last
            FROM "Booking" b
            WHERE ${PAID_LAB} ${scope(Prisma.sql`b."userId"`)}
              AND EXISTS (SELECT 1 FROM "BookingItem" i JOIN "CatalogItem" ci ON ci."partnerCode" = i."testCode"
                          WHERE i."bookingId" = b."id" AND ci."type" = 'PACKAGE')
            GROUP BY b."userId"
        ), consult AS (
            SELECT c."userId", count(*)::int AS n, max(c."startsAt") AS last
            FROM "Consultation" c WHERE ${PAID_CONSULT} ${scope(Prisma.sql`c."userId"`)} GROUP BY c."userId"
        ), cart AS (
            SELECT ca."userId", ca."lastActivityAt" AS active, (SELECT count(*)::int FROM "CartItem" ci WHERE ci."cartId" = ca."id") AS n
            FROM "Cart" ca WHERE TRUE ${scope(Prisma.sql`ca."userId"`)}
        ), promo AS (
            SELECT r."userId", array_agg(DISTINCT r."promoCodeId") AS ids
            FROM "PromoRedemption" r WHERE TRUE ${scope(Prisma.sql`r."userId"`)} GROUP BY r."userId"
        ), fam AS (
            SELECT p."userId", count(*)::int AS n,
                   bool_or(coalesce(date_part('year', age(${ts(now)}, p."dob"))::int, p."age") >= 60) AS sixty
            FROM "Patient" p WHERE lower(p."relation") <> 'self' ${scope(Prisma.sql`p."userId"`)} GROUP BY p."userId"
        ), self_patient AS (
            SELECT DISTINCT ON (p."userId") p."userId", p."age", p."dob", p."gender"
            FROM "Patient" p WHERE lower(p."relation") = 'self' ${scope(Prisma.sql`p."userId"`)} ORDER BY p."userId", p."id"
        ), last_pin AS (
            SELECT DISTINCT ON (b."userId") b."userId", b."addressPincode" AS pin
            FROM "Booking" b WHERE ${PAID_LAB} AND b."addressPincode" ~ '^[0-9]{6}$' ${scope(Prisma.sql`b."userId"`)}
            ORDER BY b."userId", ${PAID_AT} DESC
        ), addr_pin AS (
            SELECT DISTINCT ON (a."userId") a."userId", a."pincode" AS pin
            FROM "Address" a WHERE NOT a."isDeleted" AND a."pincode" ~ '^[0-9]{6}$' ${scope(Prisma.sql`a."userId"`)}
            ORDER BY a."userId", a."id" DESC
        ), camps AS (
            SELECT b."userId", array_agg(DISTINCT b."campId") AS ids
            FROM "Booking" b WHERE b."campId" IS NOT NULL ${scope(Prisma.sql`b."userId"`)} GROUP BY b."userId"
        ), facts AS (
            SELECT u."id" AS "userId", u."mobile", u."role",
                   (u."status" = 'ACTIVE') AS "active",
                   u."createdAt" AS "signedUpAt",
                   coalesce(lab.n, 0) AS "paidLabOrders",
                   coalesce(consult.n, 0) AS "paidConsults",
                   nullif(greatest(coalesce(lab.last, '-infinity'), coalesce(consult.last, '-infinity')), '-infinity') AS "lastPaidAt",
                   pkg.last AS "lastPackageAt",
                   coalesce(cart.n, 0) AS "cartItems",
                   cart.active AS "cartActiveAt",
                   coalesce(round(w."balance" * 100)::int, 0) AS "walletPaise",
                   coalesce(promo.ids, '{}') AS "promoCodeIds",
                   EXISTS (SELECT 1 FROM "User" r WHERE r."referredById" = u."id") AS "hasReferred",
                   coalesce(fam.n, 0) AS "familyCount",
                   coalesce(fam.sixty, false) AS "hasFamily60",
                   coalesce(date_part('year', age(${ts(now)}, coalesce(u."dob", sp."dob")))::int, u."age", sp."age") AS years,
                   upper(left(trim(coalesce(nullif(u."gender", ''), sp."gender", '')), 1)) AS g,
                   coalesce(last_pin.pin, addr_pin.pin) AS "pincode",
                   coalesce(camps.ids, '{}') AS "campIds",
                   EXISTS (SELECT 1 FROM "ManagerOrder" mo WHERE mo."customerId" = u."id") AS "fromManager",
                   (u."referredById" IS NOT NULL) AS "referredSignup"
            FROM "User" u
            LEFT JOIN lab ON lab."userId" = u."id"
            LEFT JOIN pkg ON pkg."userId" = u."id"
            LEFT JOIN consult ON consult."userId" = u."id"
            LEFT JOIN cart ON cart."userId" = u."id"
            LEFT JOIN "Wallet" w ON w."userId" = u."id"
            LEFT JOIN promo ON promo."userId" = u."id"
            LEFT JOIN fam ON fam."userId" = u."id"
            LEFT JOIN self_patient sp ON sp."userId" = u."id"
            LEFT JOIN last_pin ON last_pin."userId" = u."id"
            LEFT JOIN addr_pin ON addr_pin."userId" = u."id"
            LEFT JOIN camps ON camps."userId" = u."id"
            ${only}
        )
        INSERT INTO "UserMarketingFacts" ("userId", "mobile", "role", "active", "signedUpAt", "paidLabOrders", "paidConsults",
            "lastPaidAt", "lastPackageAt", "cartItems", "cartActiveAt", "walletPaise", "promoCodeIds", "hasReferred",
            "familyCount", "hasFamily60", "ageBand", "gender", "pincode", "city", "campIds", "fromManager", "referredSignup", "refreshedAt")
        SELECT f."userId", f."mobile", f."role", f."active", f."signedUpAt", f."paidLabOrders", f."paidConsults",
            f."lastPaidAt", f."lastPackageAt", f."cartItems", f."cartActiveAt", f."walletPaise", f."promoCodeIds", f."hasReferred",
            f."familyCount", f."hasFamily60",
            CASE WHEN f.years BETWEEN 18 AND 29 THEN '18-29' WHEN f.years BETWEEN 30 AND 44 THEN '30-44'
                 WHEN f.years BETWEEN 45 AND 59 THEN '45-59' WHEN f.years >= 60 THEN '60+' END,
            CASE f.g WHEN 'M' THEN 'MALE' WHEN 'F' THEN 'FEMALE' WHEN 'O' THEN 'OTHER' END,
            f."pincode", pc."city", f."campIds", f."fromManager", f."referredSignup", ${ts(now)}
        FROM facts f LEFT JOIN "PincodeCity" pc ON pc."pincode" = f."pincode" AND pc."found"
        ON CONFLICT ("userId") DO UPDATE SET
            "mobile" = EXCLUDED."mobile", "role" = EXCLUDED."role", "active" = EXCLUDED."active", "signedUpAt" = EXCLUDED."signedUpAt",
            "paidLabOrders" = EXCLUDED."paidLabOrders", "paidConsults" = EXCLUDED."paidConsults", "lastPaidAt" = EXCLUDED."lastPaidAt",
            "lastPackageAt" = EXCLUDED."lastPackageAt", "cartItems" = EXCLUDED."cartItems", "cartActiveAt" = EXCLUDED."cartActiveAt",
            "walletPaise" = EXCLUDED."walletPaise", "promoCodeIds" = EXCLUDED."promoCodeIds", "hasReferred" = EXCLUDED."hasReferred",
            "familyCount" = EXCLUDED."familyCount", "hasFamily60" = EXCLUDED."hasFamily60", "ageBand" = EXCLUDED."ageBand",
            "gender" = EXCLUDED."gender", "pincode" = EXCLUDED."pincode", "city" = EXCLUDED."city", "campIds" = EXCLUDED."campIds",
            "fromManager" = EXCLUDED."fromManager", "referredSignup" = EXCLUDED."referredSignup", "refreshedAt" = EXCLUDED."refreshedAt"`;

    // Deleted or removed accounts leave no facts behind.
    await db.$executeRaw`DELETE FROM "UserMarketingFacts" f
        WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = f."userId" AND u."deletedAt" IS NULL)
        ${opts.userIds ? Prisma.sql`AND f."userId" = ANY(${opts.userIds}::text[])` : Prisma.empty}`;
    return written;
}

/** After a paid order: refresh that person's facts without waiting for the 15-minute run. Never throws. */
export function kickMarketingFacts(userId: string) {
    refreshMarketingFacts({ userIds: [userId] }).catch((e: unknown) =>
        logger.warn({ userId, error: e instanceof Error ? e.message : String(e) }, 'marketing_facts_kick_failed'),
    );
}

export type PincodeLookup = (pincode: string) => Promise<PincodeCityResult | 'ERROR'>;

export const PINCODE_MAX_ATTEMPTS = 5;

/**
 * Looks up cities for pincodes in the facts that have no city yet, at most `limit` per run (one Google
 * call each, cached for good). New pincodes go first, then failed ones whose backoff is over
 * (1, 2, 4, 8 hours); after 5 failures a pincode stays without a city, so it can't block the queue.
 */
export async function fillPincodeCities(opts: { db?: PrismaClient; lookup?: PincodeLookup; limit?: number; now?: Date } = {}) {
    const db = opts.db ?? prisma;
    const lookup = opts.lookup ?? lookupPincodeCity;
    const now = opts.now ?? new Date();
    const rows = await db.$queryRaw<{ pincode: string; attempts: number }[]>`
        SELECT p."pincode", coalesce(pc."attempts", 0) AS "attempts"
        FROM (SELECT DISTINCT f."pincode" FROM "UserMarketingFacts" f WHERE f."pincode" IS NOT NULL) p
        LEFT JOIN "PincodeCity" pc ON pc."pincode" = p."pincode"
        WHERE pc."pincode" IS NULL OR (pc."retryAt" IS NOT NULL AND pc."retryAt" <= ${ts(now)})
        ORDER BY pc."retryAt" NULLS FIRST
        LIMIT ${opts.limit ?? 50}`;
    let found = 0;
    let failed = 0;
    for (const { pincode, attempts } of rows) {
        const r = await lookup(pincode);
        if (r === 'ERROR') {
            failed++;
            const tries = attempts + 1;
            const retryAt = tries >= PINCODE_MAX_ATTEMPTS ? null : new Date(now.getTime() + 2 ** (tries - 1) * 3600_000);
            await db.pincodeCity.upsert({ where: { pincode }, update: { attempts: tries, retryAt, fetchedAt: now }, create: { pincode, found: false, attempts: tries, retryAt, fetchedAt: now } });
            continue;
        }
        const data = { found: !!r, city: r?.city ?? null, district: r?.district ?? null, state: r?.state ?? null, retryAt: null, fetchedAt: now };
        await db.pincodeCity.upsert({ where: { pincode }, update: data, create: { pincode, ...data } });
        if (r) found++;
    }
    if (rows.length) {
        await db.$executeRaw`UPDATE "UserMarketingFacts" f SET "city" = pc."city"
            FROM "PincodeCity" pc WHERE pc."pincode" = f."pincode" AND pc."found" AND f."city" IS DISTINCT FROM pc."city"`;
    }
    return { looked: rows.length, found, failed };
}

/** Cities people can be targeted in, with how many match: the composer's city list. */
export async function campaignCities(db: PrismaClient = prisma) {
    return db.$queryRaw<{ city: string; people: number }[]>`
        SELECT f."city", count(*)::int AS "people" FROM "UserMarketingFacts" f
        WHERE f."city" IS NOT NULL AND f."active" AND f."role" = 'USER' GROUP BY f."city" ORDER BY count(*) DESC, f."city" LIMIT 200`;
}
