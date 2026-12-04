import { randomUUID } from 'crypto';
import { describe, expect, it } from 'vitest';

import { isDuplicateKeyError, readIdempotencyKey, replayStatus, requestHash, sameItems } from './bookingIdempotency';

describe('readIdempotencyKey', () => {
    it('accepts no key (the website sends none yet), the app\'s k_<uuid> and a plain UUID', () => {
        // Made at runtime: a fixed key in source reads as a leaked secret to the secret scan.
        const appKey = `k_${randomUUID()}`;
        expect(readIdempotencyKey({}, {})).toEqual({ ok: true, key: undefined });
        expect(readIdempotencyKey({ 'x-idempotency-key': appKey }, {})).toEqual({ ok: true, key: appKey });
        expect(readIdempotencyKey({}, { idempotencyKey: randomUUID() })).toMatchObject({ ok: true });
    });

    it('refuses a malformed key instead of storing it', () => {
        for (const bad of ['short', 'has space in it', 'x'.repeat(65), 'semi;colon-key', 42]) {
            expect(readIdempotencyKey({ 'x-idempotency-key': bad }, {})).toMatchObject({ ok: false, status: 400, body: { code: 'INVALID_IDEMPOTENCY_KEY' } });
        }
    });
});

describe('requestHash', () => {
    it('does not depend on field order, and treats undefined as null', () => {
        expect(requestHash({ a: 1, b: 'x', c: undefined })).toBe(requestHash({ c: null, b: 'x', a: 1 }));
    });

    it('changes with any field', () => {
        const base = { slotId: 's1', addressId: 'a1', promoCode: null, useWallet: false };
        expect(requestHash({ ...base, promoCode: 'DOC20' })).not.toBe(requestHash(base));
        expect(requestHash({ ...base, useWallet: true })).not.toBe(requestHash(base));
        expect(requestHash({ ...base, addressId: 'a2' })).not.toBe(requestHash(base));
    });
});

describe('sameItems', () => {
    it('compares tests and the people they are for, in any order', () => {
        const a = [{ testCode: 'CBC', patientId: 'p1' }, { testCode: 'LFT', patientId: 'p2' }];
        expect(sameItems(a, [...a].reverse())).toBe(true);
        expect(sameItems(a, [a[0]])).toBe(false);
        expect(sameItems(a, [{ testCode: 'CBC', patientId: 'p2' }, { testCode: 'LFT', patientId: 'p2' }])).toBe(false);
    });
});

describe('isDuplicateKeyError', () => {
    it('spots the (userId, idempotencyKey) unique violation only', () => {
        expect(isDuplicateKeyError({ code: 'P2002', meta: { target: ['userId', 'idempotencyKey'] } })).toBe(true);
        expect(isDuplicateKeyError({ code: 'P2002', meta: { target: 'Booking_userId_idempotencyKey_key' } })).toBe(true);
        expect(isDuplicateKeyError({ code: 'P2002', meta: { target: ['razorpayOrderId'] } })).toBe(false);
        expect(isDuplicateKeyError(new Error('Cart is empty'))).toBe(false);
    });
});

describe('replayStatus', () => {
    it('leaves an unpaid booking without a status, so its reply still carries the Razorpay order', () => {
        expect(replayStatus('INITIATED')).toBeNull();
    });

    it('gives anything past payment the status verify would give, so no client pays it again', () => {
        expect(replayStatus('CONFIRMED')).toBe('confirmed');
        for (const s of ['AUTHORIZED', 'PAID', 'PROCESSING', 'PARTNER_FAILED'] as const) {
            expect(replayStatus(s)).toBe('payment_received_booking_pending');
        }
    });
});
