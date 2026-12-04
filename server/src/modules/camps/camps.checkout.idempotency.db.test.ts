/**
 * POST /api/camps/checkout idempotency against real Postgres: the same rules as lab checkout
 * (src/utils/bookingIdempotency.ts). A camp booking has no cart, so its request hash covers the
 * camp, the person, their date of birth, the promo and the wallet.
 */
import { randomUUID } from 'crypto';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { describeDb, makeCatalogItem, makePatient, makeUser, resetCommerceData, testDb } from '../../test/db';
import { postJson, serve, tokenFor, useTestJwtSecret } from '../../test/http';

useTestJwtSecret();

const m = vi.hoisted(() => ({ orderCreate: vi.fn() }));

vi.mock('../../services/razorpay', () => ({ getRazorpay: () => ({ orders: { create: m.orderCreate }, payments: { refund: vi.fn() } }) }));
vi.mock('../../services/bookingFinalization', () => ({ finalizeBooking: vi.fn().mockResolvedValue({ status: 'success' }), syncManagerOrder: vi.fn() }));
vi.mock('../../utils/referralService', () => ({ tryAwardFirstOrderBonus: vi.fn() }));
vi.mock('../../middleware/rateLimiter', () => ({ rateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const { campPublicRoutes } = await import('./index');

let app: Awaited<ReturnType<typeof serve>>;
let campId: string;
const key = () => `k_${randomUUID()}`;

describeDb('camp checkout idempotency (real Postgres)', () => {
    beforeEach(async () => {
        await resetCommerceData();
        await testDb.camp.deleteMany({ where: { name: 'Idempotency camp' } });
        let n = 0;
        m.orderCreate.mockReset().mockImplementation(async () => ({ id: `order_${++n}` }));
        const item = await makeCatalogItem(`CAMP-${randomUUID().slice(0, 8)}`, 500);
        const camp = await testDb.camp.create({
            data: {
                name: 'Idempotency camp', location: 'Hall 1', city: 'Lucknow', pincode: '226001',
                startDate: new Date(Date.now() + 86_400_000), endDate: new Date(Date.now() + 3 * 86_400_000),
                price: 499, familyPrice: 899, items: { create: { catalogItemId: item.id } },
            },
        });
        campId = camp.id;
        app = app || (await serve('/camps', campPublicRoutes));
    });

    afterAll(async () => {
        await testDb?.camp.deleteMany({ where: { name: 'Idempotency camp' } });
        await app?.close();
        await testDb?.$disconnect();
    });

    async function registrant() {
        const user = await makeUser();
        const patient = await makePatient(user.id);
        return { user, patient, token: tokenFor(user as any) };
    }

    const checkout = (token: string, body: Record<string, unknown>, k?: string) =>
        postJson(`${app.url}/camps/checkout`, { campId, dob: '1990-01-01', ...body }, token, k ? { 'x-idempotency-key': k } : {});

    it('returns the same booking for the same key and registration', async () => {
        const r = await registrant();
        const k = key();
        const first = await checkout(r.token, { patientId: r.patient.id }, k);
        const again = await checkout(r.token, { patientId: r.patient.id }, k);
        expect(first.status).toBe(200);
        expect(again.body).toMatchObject({ bookingId: first.body.bookingId, razorpayOrderId: first.body.razorpayOrderId, idempotent: true });
        expect(await testDb.booking.count()).toBe(1);
        expect(m.orderCreate).toHaveBeenCalledTimes(1);
    });

    it('returns the same booking when only the date of birth changed (the website keeps its key then)', async () => {
        const r = await registrant();
        const k = key();
        const first = await checkout(r.token, { patientId: r.patient.id }, k);
        const again = await checkout(r.token, { patientId: r.patient.id, dob: '1991-02-02' }, k);
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({ bookingId: first.body.bookingId, idempotent: true });
    });

    it('refuses the same key for another person (409)', async () => {
        const r = await registrant();
        const other = await makePatient(r.user.id);
        const k = key();
        await checkout(r.token, { patientId: r.patient.id }, k);
        const res = await checkout(r.token, { patientId: other.id }, k);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
        expect(await testDb.booking.count()).toBe(1);
    });

    it("never matches another user's key", async () => {
        const a = await registrant();
        const b = await registrant();
        const k = key();
        const first = await checkout(a.token, { patientId: a.patient.id }, k);
        const second = await checkout(b.token, { patientId: b.patient.id }, k);
        expect(second.status).toBe(200);
        expect(second.body.bookingId).not.toBe(first.body.bookingId);
    });

    it('answers a key whose booking failed with 409 IDEMPOTENCY_KEY_ENDED', async () => {
        const r = await registrant();
        const k = key();
        m.orderCreate.mockRejectedValueOnce(new Error('gateway down'));
        expect((await checkout(r.token, { patientId: r.patient.id }, k)).status).toBeGreaterThanOrEqual(500);
        const again = await checkout(r.token, { patientId: r.patient.id }, k);
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('IDEMPOTENCY_KEY_ENDED');
    });

    describe('a replayed booking that is past INITIATED says how it stands, with no Razorpay order to pay twice', () => {
        const cases = [
            ['AUTHORIZED', 'payment_received_booking_pending'],
            ['PAID', 'payment_received_booking_pending'],
            ['PROCESSING', 'payment_received_booking_pending'],
            ['PARTNER_FAILED', 'payment_received_booking_pending'],
            ['CONFIRMED', 'confirmed'],
        ] as const;
        for (const [paymentStatus, status] of cases) {
            it(`${paymentStatus} → ${status}`, async () => {
                const r = await registrant();
                const k = key();
                const first = await checkout(r.token, { patientId: r.patient.id }, k);
                expect(first.body.razorpayOrderId).toBe('order_1');
                await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus } });
                const again = await checkout(r.token, { patientId: r.patient.id }, k);
                expect(again.status).toBe(200);
                expect(again.body).toMatchObject({ bookingId: first.body.bookingId, status, idempotent: true });
                expect(again.body).not.toHaveProperty('razorpayOrderId');
                expect(again.body).not.toHaveProperty('keyId');
                expect(await testDb.booking.count()).toBe(1);
                expect(m.orderCreate).toHaveBeenCalledTimes(1);
            });
        }

        it('an unpaid (INITIATED) replay still gets its Razorpay order and no status', async () => {
            const r = await registrant();
            const k = key();
            const first = await checkout(r.token, { patientId: r.patient.id }, k);
            const again = await checkout(r.token, { patientId: r.patient.id }, k);
            expect(again.body).toMatchObject({ bookingId: first.body.bookingId, razorpayOrderId: 'order_1', amount: 49900, idempotent: true });
            expect(again.body).not.toHaveProperty('status');
        });
    });

    describe('a registration refunded because the lab never took it', () => {
        it('is answered with the refund and no Razorpay order, not a 409', async () => {
            const r = await registrant();
            const k = key();
            const first = await checkout(r.token, { patientId: r.patient.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'REFUNDED', status: 'Refunded' } });
            const again = await checkout(r.token, { patientId: r.patient.id }, k);
            expect(again.status).toBe(200);
            expect(again.body).toMatchObject({ bookingId: first.body.bookingId, status: 'refunded_due_to_partner_error', idempotent: true });
            expect(again.body).not.toHaveProperty('razorpayOrderId');
            expect(again.body).not.toHaveProperty('keyId');
            expect(await testDb.booking.count()).toBe(1);
            expect(m.orderCreate).toHaveBeenCalledTimes(1);
        });

        it('one the lab took and that was refunded later still ends the key (409)', async () => {
            const r = await registrant();
            const k = key();
            const first = await checkout(r.token, { patientId: r.patient.id }, k);
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'REFUNDED', partnerBookingId: 'HL-1' } });
            const again = await checkout(r.token, { patientId: r.patient.id }, k);
            expect(again.status).toBe(409);
            expect(again.body.code).toBe('IDEMPOTENCY_KEY_ENDED');
        });
    });

    describe('one paid registration per person per camp', () => {
        for (const paymentStatus of ['AUTHORIZED', 'PAID', 'PROCESSING', 'CONFIRMED', 'PARTNER_FAILED'] as const) {
            it(`refuses a second registration (new key) while the first is ${paymentStatus}`, async () => {
                const r = await registrant();
                const first = await checkout(r.token, { patientId: r.patient.id }, key());
                await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus } });
                const second = await checkout(r.token, { patientId: r.patient.id }, key());
                expect(second.status).toBe(409);
                expect(second.body).toMatchObject({ code: 'CAMP_ALREADY_REGISTERED', bookingId: first.body.bookingId });
                expect(await testDb.booking.count()).toBe(1);
                expect(m.orderCreate).toHaveBeenCalledTimes(1);
            });
        }

        it('also refuses without a key', async () => {
            const r = await registrant();
            const first = await checkout(r.token, { patientId: r.patient.id });
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'CONFIRMED' } });
            const second = await checkout(r.token, { patientId: r.patient.id });
            expect(second.status).toBe(409);
            expect(second.body.code).toBe('CAMP_ALREADY_REGISTERED');
        });

        it('lets an unpaid or ended registration be followed by a new one', async () => {
            const r = await registrant();
            const unpaid = await checkout(r.token, { patientId: r.patient.id }, key());
            const second = await checkout(r.token, { patientId: r.patient.id }, key());
            expect(second.status).toBe(200);
            expect(second.body.bookingId).not.toBe(unpaid.body.bookingId);
            for (const paymentStatus of ['FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED'] as const) {
                await testDb.booking.updateMany({ where: { campId }, data: { paymentStatus } });
                expect((await checkout(r.token, { patientId: r.patient.id }, key())).status).toBe(200);
            }
        });

        it('lets another person of the same account register', async () => {
            const r = await registrant();
            const other = await makePatient(r.user.id);
            const first = await checkout(r.token, { patientId: r.patient.id }, key());
            await testDb.booking.update({ where: { id: first.body.bookingId }, data: { paymentStatus: 'CONFIRMED' } });
            expect((await checkout(r.token, { patientId: other.id }, key())).status).toBe(200);
        });
    });

    it('refuses a malformed key', async () => {
        const r = await registrant();
        const res = await checkout(r.token, { patientId: r.patient.id }, 'no good');
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    });
});
