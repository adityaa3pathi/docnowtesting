// The only checkout file that touches sessionStorage and crypto, so attempt.ts stays pure.
// sessionStorage survives a reload of the tab (the case that matters: a reload in the middle of
// payment) and goes with it, so a key never outlives the tab it was made in.
import { checkoutAttemptKey, forgetCheckoutAttempts, type AttemptStore, type OrderContents } from './attempt';

function storage(): AttemptStore | null {
    try {
        return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch {
        // Blocked storage (some privacy modes) throws on access.
        return null;
    }
}

/** A random id. randomUUID needs a secure context; getRandomValues does not. */
function newId(): string {
    const c = typeof crypto === 'undefined' ? undefined : crypto;
    if (c?.randomUUID) return c.randomUUID();
    if (c?.getRandomValues) return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

/** The key for this exact order; the same order on a retry, or after a reload, gets the same key. */
export const keyForCheckout = (scope: string, order: OrderContents) => checkoutAttemptKey(scope, order, storage(), newId);

/** Forgets every key in the scope: after an order is placed, or when the server says a key is spent. */
export const forgetCheckoutKeys = (scope: string) => forgetCheckoutAttempts(scope, storage());

/** The lab checkout's scope: one cart. */
export const cartScope = (cartId: string | undefined) => `cart:${cartId ?? 'none'}`;

/** The camp checkout's scope: one camp. */
export const campScope = (campId: string) => `camp:${campId}`;
