/**
 * Idempotency for lab and camp checkouts (POST /api/payments/initiate, POST /api/camps/checkout),
 * the same rules as consult booking (consultations.booking.ts):
 *
 * - A key belongs to one user: another account's key never matches (Booking @@unique([userId, idempotencyKey])).
 * - A key stands for one request: the stored hash of what was asked must match, otherwise 409.
 * - The same key and request return the booking already made, while it is live.
 * - A key whose booking ended (failed, cancelled, expired) gets a clear 409, so the client starts
 *   again with a new key, instead of a unique-constraint error.
 * - A key whose booking was paid and then refunded because the lab could not take it is answered
 *   like verify answers it (refunded_due_to_partner_error), not with a 409: see refundedByPartner.
 * - Two requests at once with the same key make one booking: the loser sees the winner's.
 *
 * The key stays optional: the website's lab checkout does not send one yet.
 */
import { createHash } from 'crypto';
import type { Booking, Prisma, PrismaClient } from '@prisma/client';

/** Same rule as consult booking: what the app (k_<uuid>) and the website (a UUID) send. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Bookings a retry should get back: alive, paid, or paid and still being placed with the lab. */
const REPLAYABLE = new Set(['INITIATED', 'AUTHORIZED', 'PAID', 'PROCESSING', 'CONFIRMED', 'PARTNER_FAILED']);
/** Bookings that are over: a new attempt needs a new key. REFUNDED is one, except as below. */
const ENDED = new Set(['FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED']);

/**
 * A booking refunded because the lab never took it (finalizeBooking or the reconciler refunded it),
 * as opposed to one placed with the lab and refunded later on cancellation (it has a partner booking
 * id). Its key is answered with the refund, not a 409: that refund can happen without verify ever
 * answering (the webhook's fallback or the retry queue, after a reload mid-verify), and neither of
 * those clears the cart. A 409 made the client retry with a fresh key against the still-full cart,
 * so the person could pay again without ever hearing the first payment was refunded.
 * Pay on collection is left out: nothing was taken, so a fresh attempt is the right answer.
 */
function refundedByPartner(booking: Pick<Booking, 'paymentStatus' | 'paymentMethod' | 'partnerBookingId'>): boolean {
    return booking.paymentStatus === 'REFUNDED' && booking.paymentMethod !== 'PAY_ON_COLLECTION' && !booking.partnerBookingId;
}

export type KeyRead = { ok: true; key: string | undefined } | { ok: false; status: 400; body: IdempotencyError };

export interface IdempotencyError {
    error: string;
    code: 'INVALID_IDEMPOTENCY_KEY' | 'IDEMPOTENCY_KEY_REUSED' | 'IDEMPOTENCY_KEY_ENDED' | 'IDEMPOTENCY_IN_PROGRESS';
}

/** The `x-idempotency-key` header (or `idempotencyKey` in the body); absent is fine, malformed is not. */
export function readIdempotencyKey(headers: Record<string, unknown>, body: Record<string, unknown> | undefined): KeyRead {
    const raw = headers['x-idempotency-key'] ?? body?.idempotencyKey;
    if (raw === undefined || raw === null || raw === '') return { ok: true, key: undefined };
    if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(raw)) {
        return { ok: false, status: 400, body: { error: 'Invalid idempotency key', code: 'INVALID_IDEMPOTENCY_KEY' } };
    }
    return { ok: true, key: raw };
}

/** A stable hash of what was asked. Key order and undefined fields do not change it. */
export function requestHash(parts: Record<string, string | number | boolean | null | undefined>): string {
    const canonical = Object.keys(parts)
        .sort()
        .map((k) => [k, parts[k] ?? null]);
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** A tested item of a booking or a cart: the test and the person it is for. */
export interface ItemRef {
    testCode: string;
    patientId: string | null;
}

/** True when the two hold the same tests for the same people (in any order). */
export function sameItems(a: ItemRef[], b: ItemRef[]): boolean {
    const key = (items: ItemRef[]) => items.map((i) => `${i.testCode}|${i.patientId ?? ''}`).sort().join('\n');
    return key(a) === key(b);
}

export type Replay =
    | { kind: 'none' }
    | { kind: 'replay'; booking: Booking }
    | { kind: 'conflict'; status: 409; body: IdempotencyError };

const conflict = (code: IdempotencyError['code'], error: string): Replay => ({ kind: 'conflict', status: 409, body: { error, code } });

export const REUSED_MESSAGE = 'This checkout key was used for a different order. Please try again.';
export const ENDED_MESSAGE = 'That checkout attempt has ended. Please try again.';
export const IN_PROGRESS_MESSAGE = 'Your booking is still being set up. Please try again in a moment.';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * What to do with a key that may have been used before.
 * `currentItems`, when given, is what the order holds now (the cart); an unpaid booking whose items
 * differ is a different order. It is skipped once the booking is paid, since the cart is cleared then.
 */
export async function findReplay(
    db: Db,
    userId: string,
    key: string,
    hash: string,
    currentItems?: () => Promise<ItemRef[]>,
): Promise<Replay> {
    const found = await db.booking.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
        include: { items: { select: { testCode: true, patientId: true } } },
    });
    if (!found) return { kind: 'none' };
    // Bookings made before request hashes were stored can't be compared; they keep the old behaviour.
    if (found.requestHash && found.requestHash !== hash) return conflict('IDEMPOTENCY_KEY_REUSED', REUSED_MESSAGE);
    if (ENDED.has(found.paymentStatus) && !refundedByPartner(found)) return conflict('IDEMPOTENCY_KEY_ENDED', ENDED_MESSAGE);
    if (!REPLAYABLE.has(found.paymentStatus) && !refundedByPartner(found)) return conflict('IDEMPOTENCY_KEY_ENDED', ENDED_MESSAGE);
    if (found.paymentStatus === 'INITIATED') {
        if (currentItems && !sameItems(found.items, await currentItems())) return conflict('IDEMPOTENCY_KEY_REUSED', REUSED_MESSAGE);
        // An online order whose Razorpay order isn't attached yet: the first request is still running.
        if (found.paymentMethod !== 'PAY_ON_COLLECTION' && found.finalAmount > 0 && !found.razorpayOrderId) {
            return conflict('IDEMPOTENCY_IN_PROGRESS', IN_PROGRESS_MESSAGE);
        }
    }
    const { items: _items, ...booking } = found;
    return { kind: 'replay', booking };
}

/** The outcome words verify uses (payments/verify.ts), so a client handles a replay and a verify alike. */
export type SettledStatus = 'confirmed' | 'payment_received_booking_pending' | 'refunded_due_to_partner_error';

/**
 * What a replayed booking says about itself. INITIATED is still unpaid: null, and the reply carries
 * its Razorpay order so the client can pay it. Anything later has been paid (or needs no payment), so
 * the reply carries a status and no Razorpay order: a client must never open checkout for it again.
 * PARTNER_FAILED is pending, as verify reports it: the retry queue is still placing it with the lab.
 * REFUNDED gets here only when the lab never took it (findReplay answers the rest with a 409).
 */
export function replayStatus(paymentStatus: Booking['paymentStatus']): SettledStatus | null {
    if (paymentStatus === 'INITIATED') return null;
    if (paymentStatus === 'CONFIRMED') return 'confirmed';
    if (paymentStatus === 'REFUNDED') return 'refunded_due_to_partner_error';
    return 'payment_received_booking_pending';
}

/** Two requests with the same key raced, and this one lost on Booking's (userId, idempotencyKey). */
export function isDuplicateKeyError(error: unknown): boolean {
    const e = error as { code?: string; meta?: { target?: unknown } } | null;
    if (!e || e.code !== 'P2002') return false;
    const target = e.meta?.target;
    const fields = Array.isArray(target) ? target.map(String) : typeof target === 'string' ? [target] : [];
    return fields.length === 0 || fields.some((f) => f.includes('idempotencyKey'));
}
