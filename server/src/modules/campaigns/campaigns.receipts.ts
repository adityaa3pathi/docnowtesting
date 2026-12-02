/**
 * P14: Expo receipts for every push (campaigns and the automatic ones), every 15 minutes.
 * A ticket only says Expo accepted the message; the receipt says whether Apple/Google took it.
 * `DeviceNotRegistered` means the app was uninstalled: that phone's token is deleted, so dead
 * tokens are found even when the send itself succeeded. Campaign deliveries get their receipt.
 */
import type { PrismaClient } from '@prisma/client';
import { prisma } from '../../db';
import { logger } from '../../utils/logger';
import { ExpoGetReceipts, getReceiptsViaExpo, pushDisabled } from '../../services/expoPush';

/** Expo keeps receipts about a day; they are ready a few minutes after the send. */
const READY_AFTER_MS = 15 * 60_000;
const KEPT_BY_EXPO_MS = 24 * 3600_000;
const FORGET_AFTER_MS = 3 * 86_400_000;
const BATCH = 1000;

type Deps = { db?: PrismaClient; now?: Date; getReceipts?: ExpoGetReceipts; maxBatches?: number };

export async function checkPushReceipts(deps: Deps = {}) {
    const result = { checked: 0, ok: 0, errors: 0, deadTokens: 0 };
    if (pushDisabled() && !deps.getReceipts) return result;
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const getReceipts = deps.getReceipts ?? getReceiptsViaExpo;

    for (let i = 0; i < (deps.maxBatches ?? 10); i++) {
        const tickets = await db.pushTicket.findMany({
            where: { checkedAt: null, createdAt: { lte: new Date(now.getTime() - READY_AFTER_MS), gte: new Date(now.getTime() - KEPT_BY_EXPO_MS) } },
            select: { id: true, token: true, deliveryId: true },
            orderBy: { createdAt: 'asc' },
            take: BATCH,
        });
        if (!tickets.length) break;
        const receipts = await getReceipts(tickets.map((t) => t.id));
        const dead: string[] = [];
        const okIds: string[] = [];
        const errors = new Map<string, string[]>();
        for (const t of tickets) {
            const r = receipts[t.id];
            if (!r) { (errors.get('UNKNOWN') ?? errors.set('UNKNOWN', []).get('UNKNOWN')!).push(t.id); continue; }
            if (r.status === 'ok') { okIds.push(t.id); continue; }
            const code = r.details?.error ?? 'Error';
            (errors.get(code) ?? errors.set(code, []).get(code)!).push(t.id);
            if (code === 'DeviceNotRegistered') dead.push(t.token);
        }
        if (okIds.length) await db.pushTicket.updateMany({ where: { id: { in: okIds } }, data: { checkedAt: now, status: 'ok' } });
        for (const [code, ids] of errors) {
            // No receipt from Expo says nothing about delivery: keep it neither ok nor an error.
            await db.pushTicket.updateMany({ where: { id: { in: ids } }, data: code === 'UNKNOWN' ? { checkedAt: now } : { checkedAt: now, status: 'error', error: code } });
            if (code === 'MessageTooBig' || code === 'InvalidCredentials' || code === 'MessageRateExceeded') {
                logger.warn({ code, count: ids.length }, 'push_receipt_error');
            }
        }
        if (dead.length) await db.pushToken.deleteMany({ where: { token: { in: [...new Set(dead)] } } });

        // A campaign delivery is delivered once any of its phones' receipts is ok.
        const deliveryIds = [...new Set(tickets.flatMap((t) => (t.deliveryId ? [t.deliveryId] : [])))];
        if (deliveryIds.length) {
            await db.$executeRaw`
                UPDATE "PushCampaignDelivery" d SET "receiptStatus" = CASE
                    WHEN EXISTS (SELECT 1 FROM "PushTicket" t WHERE t."deliveryId" = d."id" AND t."status" = 'ok') THEN 'ok'
                    ELSE (SELECT t."error" FROM "PushTicket" t WHERE t."deliveryId" = d."id" AND t."error" IS NOT NULL ORDER BY t."checkedAt" DESC LIMIT 1) END
                WHERE d."id" = ANY(${deliveryIds}::text[])`;
        }
        result.checked += tickets.length;
        result.ok += okIds.length;
        result.errors += tickets.length - okIds.length;
        result.deadTokens += new Set(dead).size;
        if (tickets.length < BATCH) break;
    }
    // Tickets Expo no longer knows about are never checked; drop them and old checked ones.
    await db.pushTicket.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - FORGET_AFTER_MS) } } });
    return result;
}

/** The app reports a tap on a campaign push. Idempotent; only the recipient's own account counts. */
export async function markOpened(userId: string, deliveryId: string, now = new Date(), db: Pick<PrismaClient, 'pushCampaignDelivery'> = prisma) {
    const { count } = await db.pushCampaignDelivery.updateMany({ where: { id: deliveryId, userId, openedAt: null, status: 'SENT' }, data: { openedAt: now } });
    return count > 0;
}
