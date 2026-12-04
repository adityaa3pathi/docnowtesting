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

    it('refuses a malformed key', async () => {
        const r = await registrant();
        const res = await checkout(r.token, { patientId: r.patient.id }, 'no good');
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    });
});
