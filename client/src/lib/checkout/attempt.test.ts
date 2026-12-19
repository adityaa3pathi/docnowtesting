import { describe, expect, it, vi } from 'vitest';
import {
    attemptName,
    checkoutAttemptKey,
    forgetCheckoutAttempts,
    isSpentKeyError,
    orderFingerprint,
    sanitizeKey,
    sendWithCheckoutKey,
    type AttemptStore,
    type OrderContents,
} from './attempt';

/** A Web Storage stand-in that can list its keys, like sessionStorage. */
function memoryStore(): AttemptStore & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (n) => map.get(n) ?? null,
        setItem: (n, v) => void map.set(n, v),
        removeItem: (n) => void map.delete(n),
        key: (i) => [...map.keys()][i] ?? null,
        get length() {
            return map.size;
        },
    };
}

// Ids are made at runtime: literal UUID-like keys trip gitleaks in CI.
const makeId = () => crypto.randomUUID();

const lab: OrderContents = {
    items: [
        { testCode: 'CBC', patientId: null },
        { testCode: 'LFT', patientId: 'pat-2' },
    ],
    slotId: 'stm-7',
    slotDate: '2026-12-10',
    addressId: 'addr-1',
    promoCode: 'DOC20',
    useWallet: false,
    billingPatientId: 'self',
    paymentMethod: 'ONLINE',
};

const refused = (code: string, status = 409) => Object.assign(new Error(code), { response: { status, data: { code, error: `server says ${code}` } } });

describe('orderFingerprint', () => {
    it('ignores item order', () => {
        expect(orderFingerprint({ ...lab, items: [...lab.items!].reverse() })).toBe(orderFingerprint(lab));
    });

    it('normalises the promo, the billed person and the payment method', () => {
        const base = orderFingerprint(lab);
        expect(orderFingerprint({ ...lab, promoCode: '  doc20 ' })).toBe(base);
        expect(orderFingerprint({ ...lab, billingPatientId: '' })).toBe(base);
        expect(orderFingerprint({ ...lab, billingPatientId: null })).toBe(base);
        expect(orderFingerprint({ ...lab, paymentMethod: undefined })).toBe(base);
        expect(orderFingerprint({ ...lab, promoCode: '' })).toBe(orderFingerprint({ ...lab, promoCode: undefined }));
    });

    it('treats an item with no person the same as an empty person', () => {
        expect(orderFingerprint({ ...lab, items: [{ testCode: 'CBC' }, { testCode: 'LFT', patientId: 'pat-2' }] })).toBe(orderFingerprint(lab));
    });

    const changes: [string, Partial<OrderContents>][] = [
        ['slot', { slotId: 'stm-8' }],
        ['date', { slotDate: '2026-12-11' }],
        ['address', { addressId: 'addr-2' }],
        ['promo', { promoCode: 'DOC30' }],
        ['no promo', { promoCode: null }],
        ['wallet', { useWallet: true }],
        ['billed person', { billingPatientId: 'pat-2' }],
        ['payment method', { paymentMethod: 'PAY_ON_COLLECTION' }],
        ['an item added', { items: [...lab.items!, { testCode: 'TSH', patientId: null }] }],
        ['an item for someone else', { items: [{ testCode: 'CBC', patientId: 'pat-3' }, lab.items![1]] }],
        ['camp person', { patientId: 'pat-9' }],
    ];
    it.each(changes)('changes with the %s', (_, change) => {
        expect(orderFingerprint({ ...lab, ...change })).not.toBe(orderFingerprint(lab));
    });

    it('is a short hex string', () => {
        expect(orderFingerprint(lab)).toMatch(/^[0-9a-f]{16}$/);
    });
});

describe('checkoutAttemptKey', () => {
    it('gives the same order the same key, and keeps it in storage', () => {
        const store = memoryStore();
        const first = checkoutAttemptKey('cart:c1', lab, store, makeId);
        expect(checkoutAttemptKey('cart:c1', lab, store, makeId)).toBe(first);
        expect(store.map.get(attemptName('cart:c1', orderFingerprint(lab)))).toBe(first);
    });

    it('matches what the server accepts', () => {
        const key = checkoutAttemptKey('cart:c1', lab, memoryStore(), makeId);
        expect(key).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
        expect(key.startsWith('k_')).toBe(true);
    });

    it('gives a changed order a new key, and the first key again when changed back', () => {
        const store = memoryStore();
        const first = checkoutAttemptKey('cart:c1', lab, store, makeId);
        const second = checkoutAttemptKey('cart:c1', { ...lab, promoCode: null }, store, makeId);
        expect(second).not.toBe(first);
        expect(checkoutAttemptKey('cart:c1', lab, store, makeId)).toBe(first);
    });

    it('keeps scopes apart', () => {
        const store = memoryStore();
        expect(checkoutAttemptKey('cart:c1', lab, store, makeId)).not.toBe(checkoutAttemptKey('cart:c2', lab, store, makeId));
    });

    it('replaces a stored value the server would refuse', () => {
        const store = memoryStore();
        store.setItem(attemptName('cart:c1', orderFingerprint(lab)), 'bad key!');
        const key = checkoutAttemptKey('cart:c1', lab, store, makeId);
        expect(key).toMatch(/^k_/);
        expect(store.getItem(attemptName('cart:c1', orderFingerprint(lab)))).toBe(key);
    });

    it('strips characters the server refuses and stays within 64', () => {
        expect(sanitizeKey('a b/c:d\n')).toBe('k_abcd');
        expect(sanitizeKey('x'.repeat(100))).toHaveLength(64);
    });

    it('still gives a key when storage throws or is missing', () => {
        const broken: AttemptStore = {
            getItem: () => { throw new Error('denied'); },
            setItem: () => { throw new Error('denied'); },
            removeItem: () => { throw new Error('denied'); },
        };
        expect(checkoutAttemptKey('cart:c1', lab, broken, makeId)).toMatch(/^k_/);
        expect(checkoutAttemptKey('cart:c1', lab, null, makeId)).toMatch(/^k_/);
    });
});

describe('forgetCheckoutAttempts', () => {
    it('forgets every key in the scope and nothing else', () => {
        const store = memoryStore();
        const a = checkoutAttemptKey('cart:c1', lab, store, makeId);
        checkoutAttemptKey('cart:c1', { ...lab, slotId: 'stm-9' }, store, makeId);
        const other = checkoutAttemptKey('cart:c12', lab, store, makeId);
        store.setItem('unrelated', 'x');

        forgetCheckoutAttempts('cart:c1', store);

        expect([...store.map.keys()].sort()).toEqual([attemptName('cart:c12', orderFingerprint(lab)), 'unrelated'].sort());
        expect(checkoutAttemptKey('cart:c12', lab, store, makeId)).toBe(other);
        expect(checkoutAttemptKey('cart:c1', lab, store, makeId)).not.toBe(a);
    });

    it('never throws', () => {
        const broken: AttemptStore = {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => { throw new Error('denied'); },
            key: () => { throw new Error('denied'); },
            length: 3,
        };
        expect(() => forgetCheckoutAttempts('cart:c1', broken)).not.toThrow();
        expect(() => forgetCheckoutAttempts('cart:c1', null)).not.toThrow();
    });
});

describe('isSpentKeyError', () => {
    it('is true only for a 409 that ended or reused the key', () => {
        expect(isSpentKeyError(refused('IDEMPOTENCY_KEY_ENDED'))).toBe(true);
        expect(isSpentKeyError(refused('IDEMPOTENCY_KEY_REUSED'))).toBe(true);
        expect(isSpentKeyError(refused('IDEMPOTENCY_IN_PROGRESS'))).toBe(false);
        expect(isSpentKeyError(refused('INVALID_IDEMPOTENCY_KEY', 400))).toBe(false);
        expect(isSpentKeyError(refused('IDEMPOTENCY_KEY_ENDED', 400))).toBe(false);
        expect(isSpentKeyError(new Error('network'))).toBe(false);
        expect(isSpentKeyError(null)).toBe(false);
    });
});

describe('sendWithCheckoutKey', () => {
    function setup() {
        const store = memoryStore();
        const keyFor = () => checkoutAttemptKey('cart:c1', lab, store, makeId);
        const forget = vi.fn(() => forgetCheckoutAttempts('cart:c1', store));
        return { store, keyFor, forget };
    }

    it('sends once with the order key when it works', async () => {
        const { keyFor, forget } = setup();
        const send = vi.fn(async (key: string) => key);
        expect(await sendWithCheckoutKey(keyFor, forget, send)).toBe(keyFor());
        expect(send).toHaveBeenCalledTimes(1);
        expect(forget).not.toHaveBeenCalled();
    });

    it.each(['IDEMPOTENCY_KEY_ENDED', 'IDEMPOTENCY_KEY_REUSED'])('retries exactly once with a fresh key on %s', async (code) => {
        const { keyFor, forget } = setup();
        const first = keyFor();
        const send = vi.fn(async (key: string) => {
            if (key === first) throw refused(code);
            return 'booked';
        });
        expect(await sendWithCheckoutKey(keyFor, forget, send)).toBe('booked');
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).not.toBe(first);
        expect(forget).toHaveBeenCalledTimes(1);
        // The fresh key is now the order's key.
        expect(keyFor()).toBe(send.mock.calls[1][0]);
    });

    it('passes a second refusal to the caller without a third try', async () => {
        const { keyFor, forget } = setup();
        const send = vi.fn(async () => { throw refused('IDEMPOTENCY_KEY_ENDED'); });
        await expect(sendWithCheckoutKey(keyFor, forget, send)).rejects.toMatchObject({ response: { data: { code: 'IDEMPOTENCY_KEY_ENDED' } } });
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('does not retry IN_PROGRESS, and keeps the key', async () => {
        const { keyFor, forget } = setup();
        const first = keyFor();
        const send = vi.fn(async () => { throw refused('IDEMPOTENCY_IN_PROGRESS'); });
        await expect(sendWithCheckoutKey(keyFor, forget, send)).rejects.toMatchObject({ response: { data: { code: 'IDEMPOTENCY_IN_PROGRESS' } } });
        expect(send).toHaveBeenCalledTimes(1);
        expect(forget).not.toHaveBeenCalled();
        expect(keyFor()).toBe(first);
    });

    it('does not retry other errors', async () => {
        const { keyFor, forget } = setup();
        const send = vi.fn(async () => { throw new Error('network'); });
        await expect(sendWithCheckoutKey(keyFor, forget, send)).rejects.toThrow('network');
        expect(send).toHaveBeenCalledTimes(1);
        expect(forget).not.toHaveBeenCalled();
    });
});
