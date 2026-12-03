/**
 * P14 campaign sender, run every minute by workers/pushCampaigns.ts.
 *
 * 1. A SCHEDULED campaign whose time has come moves to SENDING and its audience is snapshotted into
 *    QUEUED delivery rows in the same transaction, so people who join mid-send aren't added.
 * 2. Batches of up to 500 rows are claimed (`FOR UPDATE SKIP LOCKED`, then `claimedAt`), checked again
 *    (account still active, still opted in, a phone that can show it, frequency cap) and sent 100
 *    messages per Expo request. A claimed row is never sent again, so a restart mid-batch can't
 *    double-send; a row left claimed by a crash is closed as INTERRUPTED.
 * 3. Offers wait during quiet hours. A campaign past its expiry skips what's left. Cancel stops it
 *    between batches. On 429 the batch is released and the run stops; the next minute tries again.
 */
import { PrismaClient, PushCampaign } from '@prisma/client';
import { prisma } from '../../db';
import { logger } from '../../utils/logger';
import { ExpoMessage, ExpoSend, ExpoTicket, pushDisabled, sendViaExpo } from '../../services/expoPush';
import { Audience, audienceSchema, recipientsSql, ts, versionCode } from './campaigns.audience';
import { CampaignSettings, campaignSettings, inQuietHours, istDayStart, linkUrl, minAppCode } from './campaigns.config';
import { audienceEmpty, FeatureAudience, featureAudience } from '../../services/featureFlags';

export const BATCH_SIZE = 500;
export const EXPO_CHUNK = 100;
/** A row claimed this long ago whose send never finished was interrupted (the process died). */
const STALE_CLAIM_MS = 10 * 60_000;
/** One run stops claiming new batches after this long, so it fits in the minute. */
const RUN_BUDGET_MS = 40_000;
/**
 * No Expo request starts after this point of a run. Each request can take its 10 s timeout, so a run
 * ends before the 55 s worker lock expires and two runs never overlap (they would both pass the cap).
 */
const SEND_DEADLINE_MS = 44_000;

/** `audience`: who the push_campaigns flag lets us reach (read from the flag when left out). */
type Deps = { db?: PrismaClient; now?: () => Date; send?: ExpoSend; settings?: CampaignSettings; audience?: FeatureAudience };
type Clock = () => Date;

export class RateLimited extends Error {}
/** The run's time is up: unsent rows of the batch were released for the next run. */
export class OutOfTime extends Error {}

export function campaignMessage(c: Pick<PushCampaign, 'kind' | 'title' | 'body' | 'link' | 'id' | 'expiresAt'>, now: Date, deliveryId?: string): Omit<ExpoMessage, 'to'> {
    const channelId = c.kind === 'PROMOTIONAL' ? 'offers' : 'updates';
    const ttl = Math.max(60, Math.min(28 * 86_400, Math.floor((c.expiresAt.getTime() - now.getTime()) / 1000)));
    return {
        title: c.title,
        body: c.body,
        data: { url: linkUrl(c.link), channelId, kind: 'campaign', campaignId: c.id, ...(deliveryId ? { deliveryId } : {}) },
        channelId,
        // Offers make no sound; updates use the default.
        ...(c.kind === 'SERVICE' ? { sound: 'default' } : {}),
        priority: 'normal',
        ttl,
    };
}

/** Moves due campaigns to SENDING with their snapshot. Returns how many started. */
export async function startDueCampaigns(db: PrismaClient, settings: CampaignSettings, now: Date): Promise<number> {
    // During quiet hours offers wait, so only service updates (and offers past expiry, to close them) are picked.
    const quiet = inQuietHours(settings, now);
    const due = await db.pushCampaign.findMany({
        where: { status: 'SCHEDULED', scheduledFor: { lte: now }, ...(quiet ? { OR: [{ kind: 'SERVICE' }, { expiresAt: { lte: now } }] } : {}) },
        orderBy: { scheduledFor: 'asc' },
        take: 10,
    });
    let started = 0;
    for (const c of due) {
        if (c.expiresAt <= now) {
            await db.pushCampaign.updateMany({ where: { id: c.id, status: 'SCHEDULED' }, data: { status: 'FAILED', failure: 'It expired before it could be sent', finishedAt: now } });
            continue;
        }
        // Offers wait for quiet hours to end; the snapshot is taken when they really start.
        if (c.kind === 'PROMOTIONAL' && quiet) continue;
        const audience = audienceSchema.parse(c.audience) as Audience;
        await db.$transaction(async (tx) => {
            const moved = await tx.pushCampaign.updateMany({ where: { id: c.id, status: 'SCHEDULED' }, data: { status: 'SENDING', startedAt: now } });
            if (!moved.count) return;
            const recipients = recipientsSql({ kind: c.kind, audience, minAppCode: minAppCode(settings), now });
            const n = await tx.$executeRaw`
                INSERT INTO "PushCampaignDelivery" ("id", "campaignId", "userId", "status", "createdAt")
                SELECT gen_random_uuid()::text, ${c.id}, r."userId", 'QUEUED', ${ts(now)} FROM (${recipients}) r
                ON CONFLICT ("campaignId", "userId") DO NOTHING`;
            await tx.pushCampaign.update({ where: { id: c.id }, data: { recipientCount: n } });
            started++;
        }, { timeout: 60_000 });
    }
    return started;
}

type Claimed = { id: string; userId: string };

async function claimBatch(db: PrismaClient, campaignId: string, now: Date): Promise<Claimed[]> {
    return db.$queryRaw<Claimed[]>`
        UPDATE "PushCampaignDelivery" d SET "claimedAt" = ${ts(now)}
        WHERE d."id" IN (
            SELECT "id" FROM "PushCampaignDelivery"
            WHERE "campaignId" = ${campaignId} AND "status" = 'QUEUED' AND "claimedAt" IS NULL
            ORDER BY "id" LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED)
        RETURNING d."id", d."userId"`;
}

/** Closes what's left of a campaign: rows not yet claimed get `reason`. */
async function skipRemaining(db: PrismaClient, campaignId: string, reason: string) {
    await db.pushCampaignDelivery.updateMany({ where: { campaignId, status: 'QUEUED', claimedAt: null }, data: { status: 'SKIPPED', skipReason: reason } });
}

/**
 * People who paid in the last 7 days, read from the live payment columns at send time: the facts
 * table can be up to 15 minutes old, and a fresh discount right after paying full price brings
 * complaints. Reads only payment status and times, never what was bought.
 */
async function recentPayers(db: PrismaClient, userIds: string[], now: Date): Promise<Set<string>> {
    const since = new Date(now.getTime() - 7 * 86_400_000);
    const rows = await db.$queryRaw<{ userId: string }[]>`
        SELECT b."userId" FROM "Booking" b
        WHERE b."userId" = ANY(${userIds}::text[]) AND (b."paymentStatus" IN ('PAID', 'CONFIRMED') OR b."collectedAt" IS NOT NULL)
          AND coalesce(b."collectedAt", b."paidAt", b."createdAt") >= ${ts(since)}
        UNION
        SELECT c."userId" FROM "Consultation" c
        WHERE c."userId" = ANY(${userIds}::text[]) AND c."createdAt" >= ${ts(since)}
          AND c."status" IN ('CONFIRMED', 'RESCHEDULED', 'WAITING', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW_PATIENT')`;
    return new Set(rows.map((r) => r.userId));
}

/** Offers each person already got today (IST) and in the last 7 days. */
async function capCounts(db: PrismaClient, userIds: string[], now: Date) {
    const rows = await db.$queryRaw<{ userId: string; today: number; week: number }[]>`
        SELECT d."userId",
               count(*) FILTER (WHERE d."sentAt" >= ${ts(istDayStart(now))})::int AS "today",
               count(*)::int AS "week"
        FROM "PushCampaignDelivery" d JOIN "PushCampaign" c ON c."id" = d."campaignId"
        WHERE d."userId" = ANY(${userIds}::text[]) AND d."status" = 'SENT' AND c."kind" = 'PROMOTIONAL'
          AND d."sentAt" >= ${ts(new Date(now.getTime() - 7 * 86_400_000))}
        GROUP BY d."userId"`;
    return new Map(rows.map((r) => [r.userId, r]));
}

/** Sends one claimed batch. Throws RateLimited after releasing unsent rows. */
async function sendBatch(db: PrismaClient, c: PushCampaign, batch: Claimed[], settings: CampaignSettings, now: Date, send: ExpoSend, deadline: number, onlyUsers: Set<string> | null) {
    const audience = audienceSchema.parse(c.audience) as Audience;
    const ids = batch.map((b) => b.userId);
    const [users, prefs, tokens, caps, paid] = await Promise.all([
        db.user.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, deletedAt: true, role: true } }),
        db.notificationPreference.findMany({ where: { userId: { in: ids } }, select: { userId: true, promotionalOptIn: true, updatesOn: true } }),
        db.pushToken.findMany({
            where: {
                userId: { in: ids },
                appVersionCode: { gte: Math.max(minAppCode(settings), versionCode(audience.app?.minVersion) ?? 0) },
                ...(audience.app?.platforms ? { platform: { in: audience.app.platforms } } : {}),
                ...(audience.app?.openedWithinDays ? { lastSeenAt: { gte: new Date(now.getTime() - audience.app.openedWithinDays * 86_400_000) } } : {}),
            },
            select: { userId: true, token: true },
        }),
        c.kind === 'PROMOTIONAL' ? capCounts(db, ids, now) : Promise.resolve(new Map<string, { today: number; week: number }>()),
        c.kind === 'PROMOTIONAL' && audience.excludeRecentPayers ? recentPayers(db, ids, now) : Promise.resolve(new Set<string>()),
    ]);
    const userById = new Map(users.map((u) => [u.id, u]));
    const prefById = new Map(prefs.map((p) => [p.userId, p]));
    const tokensByUser = new Map<string, string[]>();
    for (const t of tokens) tokensByUser.set(t.userId, [...(tokensByUser.get(t.userId) ?? []), t.token]);

    const skips = new Map<string, string[]>();
    const skip = (id: string, reason: string) => skips.set(reason, [...(skips.get(reason) ?? []), id]);
    const outgoing: { deliveryId: string; token: string }[] = [];
    for (const b of batch) {
        const u = userById.get(b.userId);
        const pref = prefById.get(b.userId);
        const cap = caps.get(b.userId);
        // Checked again at send time, not only at the snapshot: an opt-out a minute ago counts.
        if (!u || u.deletedAt || u.status !== 'ACTIVE' || u.role === 'MANAGER' || u.role === 'SUPER_ADMIN') skip(b.id, 'INACTIVE');
        // Flag off (dark launch): only the flag's testers ever get a campaign.
        else if (onlyUsers && !onlyUsers.has(b.userId)) skip(b.id, 'NOT_TESTER');
        else if (c.kind === 'PROMOTIONAL' ? !pref?.promotionalOptIn : pref?.updatesOn === false) skip(b.id, 'OPTED_OUT');
        else if (!tokensByUser.get(b.userId)?.length) skip(b.id, 'NO_APP');
        else if (cap && (cap.today >= settings.dailyCap || cap.week >= settings.weeklyCap)) skip(b.id, 'CAPPED');
        else if (paid.has(b.userId)) skip(b.id, 'RECENTLY_PAID');
        else for (const token of tokensByUser.get(b.userId)!) outgoing.push({ deliveryId: b.id, token });
    }
    for (const [reason, rows] of skips) {
        await db.pushCampaignDelivery.updateMany({ where: { id: { in: rows } }, data: { status: 'SKIPPED', skipReason: reason } });
    }

    const okTickets = new Map<string, string[]>();
    const attempted = new Set<string>();
    const dead: string[] = [];
    for (let i = 0; i < outgoing.length; i += EXPO_CHUNK) {
        const chunk = outgoing.slice(i, i + EXPO_CHUNK);
        if (Date.now() > deadline) {
            const unsent = [...new Set(outgoing.slice(i).map((o) => o.deliveryId))].filter((d) => !attempted.has(d));
            await finishBatch(db, okTickets, attempted, dead, now);
            await db.pushCampaignDelivery.updateMany({ where: { id: { in: unsent } }, data: { claimedAt: null } });
            throw new OutOfTime('Sender run out of time');
        }
        let tickets: ExpoTicket[];
        try {
            tickets = await send(chunk.map((o) => ({ to: o.token, ...campaignMessage(c, now, o.deliveryId) }) as ExpoMessage));
        } catch (e: unknown) {
            const status = (e as { response?: { status?: number } })?.response?.status;
            // A person whose phones were split across chunks may already have one push: keep them sent.
            const unsent = [...new Set(outgoing.slice(i).map((o) => o.deliveryId))].filter((d) => !attempted.has(d));
            await finishBatch(db, okTickets, attempted, dead);
            if (status === 429) {
                await db.pushCampaignDelivery.updateMany({ where: { id: { in: unsent } }, data: { claimedAt: null } });
                throw new RateLimited('Expo push rate limit');
            }
            await db.pushCampaignDelivery.updateMany({ where: { id: { in: unsent } }, data: { status: 'FAILED', skipReason: 'SEND_ERROR' } });
            logger.warn({ campaignId: c.id, error: e instanceof Error ? e.message : String(e) }, 'push_campaign_chunk_failed');
            return;
        }
        const ticketRows: { id: string; token: string; deliveryId: string }[] = [];
        chunk.forEach((o, j) => {
            attempted.add(o.deliveryId);
            const t = tickets[j];
            if (t?.status === 'ok') {
                okTickets.set(o.deliveryId, [...(okTickets.get(o.deliveryId) ?? []), t.id]);
                ticketRows.push({ id: t.id, token: o.token, deliveryId: o.deliveryId });
            } else if (t?.status === 'error' && t.details?.error === 'DeviceNotRegistered') dead.push(o.token);
        });
        // Bookkeeping for the receipts job; the pushes already went out, so a failure here is only logged.
        if (ticketRows.length) {
            await db.pushTicket.createMany({ data: ticketRows, skipDuplicates: true })
                .catch((e: unknown) => logger.warn({ campaignId: c.id, error: e instanceof Error ? e.message : String(e) }, 'push_ticket_record_failed'));
        }
    }
    await finishBatch(db, okTickets, attempted, dead, now);
}

/** Writes a batch's outcome in three statements, whatever its size. */
async function finishBatch(db: PrismaClient, okTickets: Map<string, string[]>, attempted: Set<string>, dead: string[], now = new Date()) {
    if (okTickets.size) {
        const rows = JSON.stringify([...okTickets].map(([id, t]) => ({ id, t })));
        await db.$executeRaw`
            UPDATE "PushCampaignDelivery" d SET "status" = 'SENT', "sentAt" = ${ts(now)},
                "ticketIds" = ARRAY(SELECT jsonb_array_elements_text(x.t))
            FROM jsonb_to_recordset(${rows}::jsonb) AS x(id text, t jsonb)
            WHERE d."id" = x.id`;
    }
    const failed = [...attempted].filter((id) => !okTickets.has(id));
    if (failed.length) await db.pushCampaignDelivery.updateMany({ where: { id: { in: failed }, status: 'QUEUED' }, data: { status: 'FAILED', skipReason: 'REJECTED' } });
    if (dead.length) await db.pushToken.deleteMany({ where: { token: { in: dead } } });
    okTickets.clear();
    attempted.clear();
    dead.length = 0;
}

/** Marks a SENDING campaign SENT once no row is waiting. Rows claimed by a run that died are closed. */
async function maybeFinish(db: PrismaClient, c: PushCampaign, now: Date) {
    await db.pushCampaignDelivery.updateMany({
        where: { campaignId: c.id, status: 'QUEUED', claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
        data: { status: 'FAILED', skipReason: 'INTERRUPTED' },
    });
    const waiting = await db.pushCampaignDelivery.count({ where: { campaignId: c.id, status: 'QUEUED' } });
    if (!waiting) await db.pushCampaign.updateMany({ where: { id: c.id, status: 'SENDING' }, data: { status: 'SENT', finishedAt: now } });
}

export async function runCampaignSender(deps: Deps = {}) {
    const result = { started: 0, sent: 0, skipped: 0, rateLimited: false };
    if (pushDisabled() && !deps.send) return result;
    const db = deps.db ?? prisma;
    const clock: Clock = deps.now ?? (() => new Date());
    const send = deps.send ?? sendViaExpo;
    // Flag off with no testers: nothing moves. Scheduled campaigns wait; nothing is skipped or sent.
    // Super admins don't count: the sender never sends campaigns to staff accounts anyway.
    const audience = deps.audience ?? (await featureAudience('push_campaigns', db, { superAdmins: false }));
    if (audienceEmpty(audience)) return result;
    const onlyUsers = audience.all ? null : new Set(audience.userIds);
    const settings = deps.settings ?? (await campaignSettings(db));
    const began = Date.now();

    result.started = await startDueCampaigns(db, settings, clock());
    const sending = await db.pushCampaign.findMany({ where: { status: 'SENDING' }, orderBy: { startedAt: 'asc' } });
    for (const c of sending) {
        const now = clock();
        if (c.expiresAt <= now) {
            await skipRemaining(db, c.id, 'EXPIRED');
            await maybeFinish(db, c, now);
            continue;
        }
        if (c.kind === 'PROMOTIONAL' && inQuietHours(settings, now)) continue;
        while (Date.now() - began < RUN_BUDGET_MS) {
            // Cancel takes effect between batches.
            const live = await db.pushCampaign.findUnique({ where: { id: c.id }, select: { status: true } });
            if (live?.status !== 'SENDING') break;
            const batch = await claimBatch(db, c.id, clock());
            if (!batch.length) break;
            try {
                await sendBatch(db, c, batch, settings, clock(), send, began + SEND_DEADLINE_MS, onlyUsers);
            } catch (e) {
                if (e instanceof RateLimited) { result.rateLimited = true; return result; }
                if (e instanceof OutOfTime) return result;
                throw e;
            }
        }
        await maybeFinish(db, c, clock());
    }
    if (sending.length) {
        const counts = await db.pushCampaignDelivery.groupBy({ by: ['status'], where: { campaignId: { in: sending.map((c) => c.id) } }, _count: true });
        result.sent = counts.find((x) => x.status === 'SENT')?._count ?? 0;
        result.skipped = counts.find((x) => x.status === 'SKIPPED')?._count ?? 0;
    }
    return result;
}

export const __test = { claimBatch, capCounts };
