/**
 * One idempotency key per intended order, for the lab checkout (POST /payments/initiate) and the
 * camp checkout (POST /camps/checkout). A second click, or a retry after a reload in the middle of
 * payment, reuses the key, so the server returns the same booking instead of making a second one.
 *
 * "The same order" is everything the server hashes: change the slot, date, address, promo, wallet,
 * who is billed, how it is paid, the items, or (for a camp) the person, and it is a new order with a
 * new key. Otherwise the server would refuse the key (409 IDEMPOTENCY_KEY_REUSED) or, before it
 * checked, hand back the first booking at its old price.
 *
 * Mirrors docnow-mobile src/lib/checkout/attempt.ts. Pure: storage and the id generator are passed
 * in (see ./browser.ts for the sessionStorage and crypto binding), and storage failures never block
 * checkout.
 */

export const ATTEMPT_PREFIX = 'checkout-attempt:';

/** What the server accepts in x-idempotency-key. */
export const CHECKOUT_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** The part of Web Storage this needs; sessionStorage fits. */
export interface AttemptStore {
    getItem(name: string): string | null;
    setItem(name: string, value: string): void;
    removeItem(name: string): void;
    key?(index: number): string | null;
    readonly length?: number;
}

/**
 * What the order is. Missing fields mean the same as their defaults. A lab order has items, slot,
 * date and address; a camp order has the person (patientId) and never the date of birth, which the
 * server leaves out of its hash too.
 */
export interface OrderContents {
    items?: readonly { testCode: string; patientId?: string | null }[];
    slotId?: string | null;
    slotDate?: string | null;
    addressId?: string | null;
    patientId?: string | null;
    promoCode?: string | null;
    useWallet?: boolean;
    billingPatientId?: string | null;
    paymentMethod?: string | null;
}

/** FNV-1a, 32 bits, from a given start: enough to tell one browser's orders apart. */
function fnv1a(text: string, seed: number): string {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/**
 * A short, stable fingerprint of the order. Item order does not matter; a promo code's case and
 * spaces, an empty promo, `self` as the billed person and an unset payment method (online) are
 * normalised, the same way the server normalises them before hashing.
 */
export function orderFingerprint(order: OrderContents): string {
    const canonical = JSON.stringify({
        items: (order.items ?? []).map((i) => `${i.testCode}|${i.patientId ?? ''}`).sort(),
        slot: order.slotId ?? '',
        date: order.slotDate ?? '',
        address: order.addressId ?? '',
        patient: order.patientId ?? '',
        promo: (order.promoCode ?? '').trim().toUpperCase(),
        wallet: Boolean(order.useWallet),
        billed: order.billingPatientId && order.billingPatientId !== 'self' ? order.billingPatientId : '',
        method: order.paymentMethod || 'ONLINE',
    });
    return `${fnv1a(canonical, 0x811c9dc5)}${fnv1a(canonical, 0x01000193)}`;
}

/** Where a key is kept: one scope (a cart, a camp) holds the keys of its orders. */
export function attemptName(scope: string, fingerprint: string): string {
    return `${ATTEMPT_PREFIX}${scope}:${fingerprint}`;
}

/** k_<id>, cut to what the server accepts. */
export function sanitizeKey(id: string): string {
    return `k_${id.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64);
}

/** The key for this exact order: the one already kept for it, or a new one (kept if storage works). */
export function checkoutAttemptKey(scope: string, order: OrderContents, store: AttemptStore | null, makeId: () => string): string {
    const name = attemptName(scope, orderFingerprint(order));
    try {
        const existing = store?.getItem(name);
        // A value someone edited by hand would only earn a 400; make a new one instead.
        if (existing && CHECKOUT_KEY_PATTERN.test(existing)) return existing;
    } catch {
        // Storage failed: a fresh key still makes one booking for this attempt.
    }
    const key = sanitizeKey(makeId());
    try {
        store?.setItem(name, key);
    } catch {
        // The key still works for this attempt.
    }
    return key;
}

/**
 * Every key in this scope goes: other slots and earlier versions of the order included. Called once
 * an order is placed (a key left behind would bring this booking back for the same order later) and
 * when the server says a key is spent.
 */
export function forgetCheckoutAttempts(scope: string, store: AttemptStore | null): void {
    if (!store) return;
    const prefix = `${ATTEMPT_PREFIX}${scope}:`;
    const names: string[] = [];
    try {
        const count = store.length ?? 0;
        for (let i = 0; i < count; i++) {
            const name = store.key?.(i);
            if (name?.startsWith(prefix)) names.push(name);
        }
    } catch {
        // Nothing listed, nothing to forget.
    }
    for (const name of names) {
        try {
            store.removeItem(name);
        } catch {
            // Nothing to forget.
        }
    }
}

/** The server's error code, if the error is an HTTP answer with one. */
export function checkoutErrorCode(error: unknown): string | undefined {
    const code = (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code;
    return typeof code === 'string' ? code : undefined;
}

/**
 * The server's answers for a key that can no longer place this order: its booking ended (payment
 * failed, cancelled, expired, refunded), or the key was used for a different order. A fresh key
 * fixes both. IDEMPOTENCY_IN_PROGRESS is not one of them: the first request is still running, and
 * a new key would make a second booking.
 */
const SPENT_KEY_CODES = new Set(['IDEMPOTENCY_KEY_ENDED', 'IDEMPOTENCY_KEY_REUSED']);

export function isSpentKeyError(error: unknown): boolean {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    const code = checkoutErrorCode(error);
    return status === 409 && code !== undefined && SPENT_KEY_CODES.has(code);
}

/**
 * Sends the order with its key. If the server says the key is spent, forgets the scope's keys and
 * sends once more with a fresh one; any other error, or a second refusal, goes to the caller.
 */
export async function sendWithCheckoutKey<T>(
    keyFor: () => string | Promise<string>,
    forgetKeys: () => void | Promise<void>,
    send: (key: string) => Promise<T>,
): Promise<T> {
    try {
        return await send(await keyFor());
    } catch (error) {
        if (!isSpentKeyError(error)) throw error;
        await forgetKeys();
        return send(await keyFor());
    }
}
