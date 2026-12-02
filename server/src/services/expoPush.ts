/**
 * Expo push transport shared by every notification source (consultations, lab reports).
 * Callers decide what to send and claim it in their own outbox; this sends and cleans up.
 */
import axios from 'axios';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../utils/logger';

/** `offers` and `updates` are P14 campaign channels; clinical channels never carry campaigns. */
export type PushChannelId = 'teleconsult-call' | 'prescriptions-reports' | 'reminders' | 'offers' | 'updates';

export interface ExpoMessage<D extends object = Record<string, unknown>> {
    to: string;
    title: string;
    body: string;
    /** Must carry `url` (a docnow:// link the app opens on tap) and `channelId`. */
    data: D & { url: string; channelId: PushChannelId };
    channelId: PushChannelId;
    /** Omitted for quiet offers. */
    sound?: string;
    priority: 'high' | 'normal';
    ttl: number;
    interruptionLevel?: 'active' | 'time-sensitive';
}

export type ExpoTicket = { status: 'ok'; id: string } | { status: 'error'; message: string; details?: { error?: string } };
export type ExpoSend = (messages: ExpoMessage[]) => Promise<ExpoTicket[]>;

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const authHeader = () => (process.env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {});

/** Tests and local runs set EXPO_PUSH_DISABLED=1; callers still run when a sender is injected. */
export const pushDisabled = () => process.env.EXPO_PUSH_DISABLED === '1';

/** Sends one batch (Expo allows 100 per request); tickets come back in message order. */
export const sendViaExpo: ExpoSend = async (messages) => {
    const { data } = await axios.post(EXPO_PUSH_URL, messages, {
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authHeader() },
        timeout: 10_000,
    });
    if (!Array.isArray(data?.data)) throw new Error(`Expo push rejected the request: ${JSON.stringify(data?.errors ?? data).slice(0, 300)}`);
    return data.data as ExpoTicket[];
};

export type ExpoReceipt = { status: 'ok' } | { status: 'error'; message?: string; details?: { error?: string } };
export type ExpoGetReceipts = (ids: string[]) => Promise<Record<string, ExpoReceipt>>;

/** Receipts for up to 1,000 ticket ids; ids Expo no longer knows (older than a day) are simply missing. */
export const getReceiptsViaExpo: ExpoGetReceipts = async (ids) => {
    const { data } = await axios.post(EXPO_RECEIPTS_URL, { ids }, {
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authHeader() },
        timeout: 15_000,
    });
    if (!data?.data || typeof data.data !== 'object') throw new Error(`Expo receipts rejected the request: ${JSON.stringify(data?.errors ?? data).slice(0, 300)}`);
    return data.data as Record<string, ExpoReceipt>;
};

type TicketDb = Pick<PrismaClient, 'pushToken'> & Partial<Pick<PrismaClient, 'pushTicket'>>;

/** Keeps the accepted tickets so the receipts job (P14) can find uninstalled apps and failures. */
export async function recordTickets(db: TicketDb, tokens: string[], tickets: ExpoTicket[], deliveryId?: string) {
    if (!db.pushTicket) return;
    const data = tickets.flatMap((t, i) => (t?.status === 'ok' && tokens[i] ? [{ id: t.id, token: tokens[i], deliveryId: deliveryId ?? null }] : []));
    if (data.length) await db.pushTicket.createMany({ data, skipDuplicates: true });
}

/**
 * Sends the message to each of a person's phones and forgets phones whose app was uninstalled.
 * Returns the accepted ticket ids; throws when no phone accepted it, so the caller can retry.
 */
export async function deliverPush<D extends object>(
    db: TicketDb,
    tokens: string[],
    message: Omit<ExpoMessage<D>, 'to'>,
    send: ExpoSend,
): Promise<{ ticketIds: string[]; dead: string[] }> {
    const tickets = await send(tokens.map((to) => ({ to, ...message }) as ExpoMessage));
    const dead = tokens.filter((_, i) => {
        const t = tickets[i];
        return t?.status === 'error' && t.details?.error === 'DeviceNotRegistered';
    });
    if (dead.length) await db.pushToken.deleteMany({ where: { token: { in: dead } } });
    // The push went out: a failed bookkeeping write must not make the caller retry and send it twice.
    await recordTickets(db, tokens, tickets).catch((e: unknown) => logger.warn({ error: e instanceof Error ? e.message : String(e) }, 'push_ticket_record_failed'));
    const ticketIds = tickets.flatMap((t) => (t.status === 'ok' ? [t.id] : []));
    if (!ticketIds.length) {
        const first = tickets.find((t) => t.status === 'error');
        throw new Error(first && first.status === 'error' ? first.message : 'No push ticket returned');
    }
    return { ticketIds, dead };
}
