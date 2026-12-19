/**
 * POST /api/payments/initiate idempotency against real Postgres: the same key and order return the
 * same booking; a key is one user's; a changed order or an ended booking gets a clear 409 instead
 * of a second booking or a database error; and two requests at once make one booking.
 */
import { randomUUID } from 'crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDb, makeAddress, makeCartWithItem, makeCatalogItem, makePromo, makeUser, makeWallet, resetCommerceData, testDb } from '../../test/db';
import { postJson, serve, tokenFor, useTestJwtSecret } from '../../test/http';

useTestJwtSecret();

const m = vi.hoisted(() => ({ orderCreate: vi.fn(), finalize: vi.fn(), bonus: vi.fn() }));

vi.mock('../../services/razorpay', () => ({ getRazorpay: () => ({ orders: { create: m.orderCreate }, payments: { refund: vi.fn() } }) }));
vi.mock('../../services/bookingFinalization', () => ({ finalizeBooking: m.finalize, syncManagerOrder: vi.fn() }));
vi.mock('../../utils/referralService', () => ({ tryAwardFirstOrderBonus: m.bonus }));
vi.mock('../../middleware/rateLimiter', () => ({ rateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const { default: paymentsRouter } = await import('../../routes/payments');

let app: Awaited<ReturnType<typeof serve>>;
const key = () => `k_${randomUUID()}`;

describeDb('lab checkout idempotency (real Postgres)', () => {
    beforeEach(async () => {
        await resetCommerceData();
        let n = 0;
        m.orderCreate.mockReset().mockImplementation(async () => ({ id: `order_${++n}` }));
        m.finalize.mockReset().mockResolvedValue({ status: 'success' });
        m.bonus.mockReset().mockResolvedValue(undefined);
        app = app || (await serve('/payments', paymentsRouter));
    });

    afterAll(async () => {
        await app?.close();
        await testDb?.$disconnect();
    });

    async function shopper(price = 1000) {
        const user = await makeUser();
        const address = await makeAddress(user.id);
        const { cart, testCode } = await makeCartWithItem(user.id, { price });
        return { user, address, cart, testCode, token: tokenFor(user as any) };
    }

    const initiate = (token: string, body: Record<string, unknown>, k?: string) =>
        postJson(`${app.url}/payments/initiate`, { slot_id: 'stm_1', slotDate: '2026-12-05', ...body }, token, k ? { 'x-idempotency-key': k } : {});

    it('returns the same booking and Razorpay order for the same key and order', async () => {
        const s = await shopper();
        const k = key();
        const first = await initiate(s.token, { addressId: s.address.id }, k);
        const again = await initiate(s.token, { addressId: s.address.id }, k);
        expect(first.status).toBe(200);
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({ bookingId: first.body.bookingId, razorpayOrderId: first.body.razorpayOrderId, idempotent: true });
        expect(await testDb.booking.count()).toBe(1);
        expect(m.orderCreate).toHaveBeenCalledTimes(1);
        const booking = await testDb.booking.findUniqueOrThrow({ where: { id: first.body.bookingId } });
        expect(booking.requestHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('still works without a key (the website), making a booking each time as before', async () => {
        const s = await shopper();
        expect((await initiate(s.token, { addressId: s.address.id })).status).toBe(200);
        expect((await initiate(s.token, { addressId: s.address.id })).status).toBe(200);
        expect(await testDb.booking.count()).toBe(2);
    });

    it('refuses a malformed key', async () => {
        const s = await shopper();
        const res = await initiate(s.token, { addressId: s.address.id }, 'bad key!');
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
        expect(await testDb.booking.count()).toBe(0);
    });

    describe('the same key for a different order is refused (409), not answered with the old booking', () => {
        it('another address, promo or wallet choice', async () => {
            const s = await shopper();
            const k = key();
            await initiate(s.token, { addressId: s.address.id }, k);
            const other = await makeAddress(s.user.id);
            const promo = await makePromo({ discountValue: 100 });
            await makeWallet(s.user.id, 50);
            for (const change of [{ addressId: other.id }, { addressId: s.address.id, promoCode: promo.code }, { addressId: s.address.id, useWallet: true }]) {
                const res = await initiate(s.token, change, k);
                expect(res.status).toBe(409);
                expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
            }
            expect(await testDb.booking.count()).toBe(1);
            // Nothing was taken for the refused attempts.
            expect((await testDb.wallet.findFirstOrThrow({ where: { userId: s.user.id } })).balance).toBe(50);
            expect((await testDb.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).redeemedCount).toBe(0);
        });

        it('a test added to the cart while the booking is unpaid', async () => {
            const s = await shopper();
            const k = key();
            await initiate(s.token, { addressId: s.address.id }, k);
            await makeCatalogItem('EXTRA-1', 300);
            await testDb.cartItem.create({ data: { cartId: s.cart.id, testCode: 'EXTRA-1', testName: 'Extra', price: 300 } });
            const res = await initiate(s.token, { addressId: s.address.id }, k);
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
        });
    });

    it("never matches another user's key", async () => {
        const a = await shopper();
        const b = await shopper();
        const k = key();
        const first = await initiate(a.token, { addressId: a.address.id }, k);
        const second = await initiate(b.token, { addressId: b.address.id }, k);
        expect(second.status).toBe(200);
        expect(second.body.bookingId).not.toBe(first.body.bookingId);
        expect(second.body.idempotent).toBeUndefined();
        expect(await testDb.booking.count()).toBe(2);
    });

    it('answers a key whose booking failed (Razorpay was down) with a clear 409, not a database error', async () => {
        const s = await shopper();
        const k = key();
        m.orderCreate.mockRejectedValueOnce(new Error('gateway down'));
        expect((await initiate(s.token, { addressId: s.address.id }, k)).status).toBe(500);
        const again = await initiate(s.token, { addressId: s.address.id }, k);
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('IDEMPOTENCY_KEY_ENDED');
        // A new key works.
        expect((await initiate(s.token, { addressId: s.address.id }, key())).status).toBe(200);
    });

    it('treats every ended status the same way', async () => {
        const s = await shopper();
        for (const status of ['CANCELLED', 'EXPIRED'] as const) {
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: status } });
            const res = await initiate(s.token, { addressId: s.address.id }, k);
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('IDEMPOTENCY_KEY_ENDED');
        }
    });

    describe('a booking refunded because the lab never took it', () => {
        // Paid, the lab refused it, the webhook fallback or the retry queue refunded it. Verify never
        // answered, so nothing cleared the cart; the person presses Pay again with the same key.
        it('is answered with the refund and no Razorpay order, not a 409 that leads to paying again', async () => {
            const s = await shopper();
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'REFUNDED', status: 'Refunded' } });
            // The cart is still full: the refund did not come through verify.
            expect(await testDb.cartItem.count({ where: { cartId: s.cart.id } })).toBe(1);
            const again = await initiate(s.token, { addressId: s.address.id }, k);
            expect(again.status).toBe(200);
            expect(again.body).toMatchObject({ bookingId: first.body.bookingId, status: 'refunded_due_to_partner_error', idempotent: true });
            expect(again.body).not.toHaveProperty('razorpayOrderId');
            expect(again.body).not.toHaveProperty('keyId');
            expect(await testDb.booking.count()).toBe(1);
            expect(m.orderCreate).toHaveBeenCalledTimes(1);
        });

        it('a zero-amount order refunded the same way says so too, on the first reply and on a replay', async () => {
            const s = await shopper();
            await makeWallet(s.user.id, 100000);
            m.finalize.mockImplementationOnce(async (bookingId: string) => {
                await testDb.booking.update({ where: { id: bookingId }, data: { paymentStatus: 'REFUNDED', status: 'Refunded' } });
                return { status: 'refunded_due_to_partner_error' };
            });
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id, useWallet: true }, k);
            expect(first.body).toMatchObject({ status: 'refunded_due_to_partner_error', amount: 0 });
            const again = await initiate(s.token, { addressId: s.address.id, useWallet: true }, k);
            expect(again.status).toBe(200);
            expect(again.body).toMatchObject({ bookingId: first.body.bookingId, status: 'refunded_due_to_partner_error', amount: 0, idempotent: true });
        });

        it('a request for a different order with that key is still refused as reused', async () => {
            const s = await shopper();
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'REFUNDED' } });
            const other = await makeAddress(s.user.id);
            const res = await initiate(s.token, { addressId: other.id }, k);
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
        });
    });

    describe('other refunds still end the key (409 ENDED)', () => {
        it('a booking the lab took and that was refunded on cancellation', async () => {
            const s = await shopper();
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'REFUNDED', partnerBookingId: 'HL-1' } });
            const res = await initiate(s.token, { addressId: s.address.id }, k);
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('IDEMPOTENCY_KEY_ENDED');
        });

        it('a pay-on-collection booking, where nothing was taken', async () => {
            const s = await shopper();
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'REFUNDED', paymentMethod: 'PAY_ON_COLLECTION' } });
            const res = await initiate(s.token, { addressId: s.address.id }, k);
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('IDEMPOTENCY_KEY_ENDED');
        });
    });

    it('returns a paid booking even after its cart was cleared (a lost response, retried)', async () => {
        // The wallet covers the whole order, so it is paid and the cart cleared at once.
        const s = await shopper();
        await makeWallet(s.user.id, 100000);
        const k = key();
        const first = await initiate(s.token, { addressId: s.address.id, useWallet: true }, k);
        expect(first.body).toMatchObject({ status: 'confirmed', amount: 0 });
        expect(await testDb.cartItem.count({ where: { cartId: s.cart.id } })).toBe(0);
        const again = await initiate(s.token, { addressId: s.address.id, useWallet: true }, k);
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({ bookingId: first.body.bookingId, amount: 0, idempotent: true });
        expect(m.finalize).toHaveBeenCalledTimes(1);
    });

    describe('a replayed booking that is past INITIATED says how it stands, with no Razorpay order to pay twice', () => {
        // Payment taken, verify failed or stayed pending, the cart kept its key, Pay pressed again.
        const cases = [
            ['AUTHORIZED', 'payment_received_booking_pending'],
            ['PAID', 'payment_received_booking_pending'],
            ['PROCESSING', 'payment_received_booking_pending'],
            ['PARTNER_FAILED', 'payment_received_booking_pending'],
            ['CONFIRMED', 'confirmed'],
        ] as const;
        for (const [paymentStatus, status] of cases) {
            it(`${paymentStatus} → ${status}`, async () => {
                const s = await shopper();
                const k = key();
                const first = await initiate(s.token, { addressId: s.address.id }, k);
                expect(first.body.razorpayOrderId).toBe('order_1');
                await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus } });
                const again = await initiate(s.token, { addressId: s.address.id }, k);
                expect(again.status).toBe(200);
                expect(again.body).toMatchObject({ bookingId: first.body.bookingId, status, idempotent: true });
                expect(again.body).not.toHaveProperty('razorpayOrderId');
                expect(again.body).not.toHaveProperty('keyId');
                expect(await testDb.booking.count()).toBe(1);
                expect(m.orderCreate).toHaveBeenCalledTimes(1);
            });
        }

        it('an unpaid (INITIATED) replay still gets its Razorpay order and no status', async () => {
            const s = await shopper();
            const k = key();
            const first = await initiate(s.token, { addressId: s.address.id }, k);
            const again = await initiate(s.token, { addressId: s.address.id }, k);
            expect(again.body).toMatchObject({ bookingId: first.body.bookingId, razorpayOrderId: first.body.razorpayOrderId, amount: first.body.amount, idempotent: true });
            expect(again.body).not.toHaveProperty('status');
        });
    });

    it('makes one booking when the same key arrives twice at once', async () => {
        const s = await shopper();
        const k = key();
        const [a, b] = await Promise.all([initiate(s.token, { addressId: s.address.id }, k), initiate(s.token, { addressId: s.address.id }, k)]);
        expect(await testDb.booking.count()).toBe(1);
        const ok = [a, b].filter((r) => r.status === 200);
        expect(ok.length).toBeGreaterThanOrEqual(1);
        for (const r of ok) expect(r.body.bookingId).toBe(ok[0].body.bookingId);
        // A loser that arrived before the winner had its Razorpay order is told to try again shortly.
        for (const r of [a, b].filter((x) => x.status !== 200)) {
            expect(r.status).toBe(409);
            expect(r.body.code).toBe('IDEMPOTENCY_IN_PROGRESS');
        }
    });
});
