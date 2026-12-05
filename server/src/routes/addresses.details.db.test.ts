/** Address S3: label, house, street, landmark and formatted address through the customer and manager routes. */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { describeDb, makeUser, resetCommerceData, testDb } from '../test/db';
import { getJson, postJson, serve, tokenFor, useTestJwtSecret } from '../test/http';

useTestJwtSecret();
vi.mock('../utils/geocoding', () => ({ getGeodataFromAddress: async () => null, getGeodataFromPincode: async () => null }));
vi.mock('../services/bookingFinalization', () => ({ finalizeBooking: async () => ({ status: 'success' }) }));
vi.mock('../services/razorpay', () => ({ getRazorpay: () => { throw new Error('Razorpay is not available in tests'); } }));

const { default: addressesRouter } = await import('./addresses');
const { default: managerRouter } = await import('./manager');

let app: Awaited<ReturnType<typeof serve>>;
let mgr: Awaited<ReturnType<typeof serve>>;
const put = async (url: string, body: unknown, token: string) => {
    const res = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) as any };
};

const formattedAddress = 'Sipri Bazar, Jhansi, Uttar Pradesh 284003, India';
const spot = { city: 'Jhansi', pincode: '284003', lat: '25.44', long: '78.56', formattedAddress };

describeDb('address details', () => {
    beforeEach(async () => {
        await resetCommerceData();
        app = app || (await serve('/addresses', addressesRouter));
        mgr = mgr || (await serve('/manager', managerRouter));
    });
    afterAll(async () => {
        await app?.close();
        await mgr?.close();
        await testDb?.$disconnect();
    });

    it('saves the details, builds line1 for older readers and returns them in the list', async () => {
        const user = await makeUser();
        const token = tokenFor(user as any);
        const res = await postJson(`${app.url}/addresses`, { ...spot, house: ' Flat 302 ', street: '', landmark: 'Near City Mall', label: 'home' }, token);
        expect(res.status).toBe(201);
        expect(res.body.address).toMatchObject({ line1: 'Flat 302, Sipri Bazar', label: 'Home', house: 'Flat 302', street: null, landmark: 'Near City Mall', formattedAddress });
        const list = await getJson(`${app.url}/addresses`, token);
        expect(list.body).toHaveLength(1);
        expect(list.body[0]).toMatchObject({ label: 'Home', house: 'Flat 302', landmark: 'Near City Mall' });
    });

    it('still takes a plain line1 (older apps and the website), leaving the details empty', async () => {
        const token = tokenFor((await makeUser()) as any);
        const res = await postJson(`${app.url}/addresses`, { line1: '12 Test Road', city: 'Jaipur', pincode: '302001', lat: '26.9', long: '75.7' }, token);
        expect(res.status).toBe(201);
        expect(res.body.address).toMatchObject({ line1: '12 Test Road', label: null, house: null, landmark: null, formattedAddress: null });
    });

    it('refuses a label other than Home, Work or Other, and a missing house and line1', async () => {
        const token = tokenFor((await makeUser()) as any);
        const bad = await postJson(`${app.url}/addresses`, { ...spot, house: 'H-1', label: 'Mom' }, token);
        expect(bad.status).toBe(400);
        expect(bad.body.error).toMatch(/Home, Work or Other/);
        expect((await postJson(`${app.url}/addresses`, { ...spot, formattedAddress: undefined }, token)).status).toBe(400);
        expect(await testDb.address.count()).toBe(0);
    });

    it('an edit replaces the row, keeps details it was not sent, clears ones sent empty and rebuilds line1', async () => {
        const token = tokenFor((await makeUser()) as any);
        const first = (await postJson(`${app.url}/addresses`, { ...spot, house: 'Flat 302', street: 'Shanti Apartments', landmark: 'Near City Mall', label: 'Work' }, token)).body.address;
        expect(first.line1).toBe('Flat 302, Shanti Apartments, Sipri Bazar');
        const res = await put(`${app.url}/addresses/${first.id}`, { house: 'Flat 401', landmark: '' }, token);
        expect(res.status).toBe(200);
        expect(res.body.address.id).not.toBe(first.id);
        expect(res.body.address).toMatchObject({ line1: 'Flat 401, Shanti Apartments, Sipri Bazar', label: 'Work', street: 'Shanti Apartments', landmark: null, formattedAddress, city: 'Jhansi', pincode: '284003' });
        expect((await testDb.address.findUniqueOrThrow({ where: { id: first.id } })).isDeleted).toBe(true);
        const relabel = await put(`${app.url}/addresses/${res.body.address.id}`, { label: null }, token);
        expect(relabel.body.address).toMatchObject({ label: null, line1: 'Flat 401, Shanti Apartments, Sipri Bazar' });
        expect((await put(`${app.url}/addresses/${relabel.body.address.id}`, { label: 'Gym' }, token)).status).toBe(400);
    });

    it('the manager can save and edit the same details for a customer', async () => {
        const customer = await makeUser();
        const token = tokenFor((await makeUser({ role: 'MANAGER' })) as any);
        const created = await postJson(`${mgr.url}/manager/users/${customer.id}/addresses`, { ...spot, house: 'H-12', label: 'Other', landmark: 'Opp. temple' }, token);
        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({ line1: 'H-12, Sipri Bazar', label: 'Other', landmark: 'Opp. temple', userId: customer.id });
        const edited = await put(`${mgr.url}/manager/users/${customer.id}/addresses/${created.body.id}`, { street: 'MG Road' }, token);
        expect(edited.status).toBe(200);
        expect(edited.body).toMatchObject({ id: created.body.id, line1: 'H-12, MG Road, Sipri Bazar', label: 'Other', street: 'MG Road' });
        const bad = await put(`${mgr.url}/manager/users/${customer.id}/addresses/${created.body.id}`, { label: 'Gym' }, token);
        expect(bad.status).toBe(400);
        expect(bad.body.error).toMatch(/Home, Work or Other/);
        // A two-character house where the map gives no area is still an address.
        const short = await postJson(`${mgr.url}/manager/users/${customer.id}/addresses`, { ...spot, formattedAddress: 'Jhansi, Uttar Pradesh 284003, India', house: '12' }, token);
        expect(short.status).toBe(201);
        expect(short.body.line1).toBe('12');
        // A row the customer deleted is not edited.
        await testDb.address.update({ where: { id: short.body.id }, data: { isDeleted: true } });
        expect((await put(`${mgr.url}/manager/users/${customer.id}/addresses/${short.body.id}`, { landmark: 'X' }, token)).status).toBe(404);
    });

    it('an older app editing line1 alone replaces the parts, so a later edit does not bring the old house back', async () => {
        const token = tokenFor((await makeUser()) as any);
        const first = (await postJson(`${app.url}/addresses`, { ...spot, house: 'Flat 302' }, token)).body.address;
        const oldApp = (await put(`${app.url}/addresses/${first.id}`, { line1: 'Flat 401, Sipri Bazar' }, token)).body.address;
        expect(oldApp).toMatchObject({ line1: 'Flat 401, Sipri Bazar', house: 'Flat 401, Sipri Bazar', street: null, formattedAddress: null });
        const next = (await put(`${app.url}/addresses/${oldApp.id}`, { landmark: 'Near City Mall', street: 'MG Road' }, token)).body.address;
        expect(next.line1).toBe('Flat 401, Sipri Bazar, MG Road');
    });
});
