/** Saved medicine sets (real Postgres): a doctor's own groups of medicines for the prescription pad. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, makeDoctor, makeUser, testDb } from './test/db';
import { serve, tokenFor, useTestJwtSecret } from './test/http';

useTestJwtSecret();

const BP = [
    { name: 'Telmisartan', strength: '40 mg', dose: '1 tablet', doseTimes: ['MORNING'], foodTiming: 'AFTER_FOOD', durationDays: 30 },
    { name: 'Amlodipine', strength: '5 mg', dose: '1 tablet', doseTimes: ['NIGHT', 'MORNING'] },
];

describeDb('doctor medicine sets (real Postgres)', () => {
    let app: { url: string; close: () => Promise<void> };

    beforeAll(async () => {
        const routes = await import('./doctors.routes');
        app = await serve('/doctor', routes.doctorRoutes);
    });
    afterAll(async () => app?.close());

    async function as(user: { id: string }) {
        const u = await testDb.user.findUniqueOrThrow({ where: { id: user.id } });
        const call = async (method: string, path: string, body?: unknown) => {
            const res = await fetch(`${app.url}/doctor/me/medicine-sets${path}`, {
                method,
                headers: { authorization: `Bearer ${tokenFor(u)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
                body: body ? JSON.stringify(body) : undefined,
            });
            return { status: res.status, body: await res.json() };
        };
        return call;
    }

    it('saves a set with full medicine details, lists them A to Z, updates and deletes', async () => {
        const { user } = await makeDoctor();
        const call = await as(user);

        const made = await call('POST', '', { name: ' BP ', medicines: BP });
        expect(made.status).toBe(201);
        expect(made.body).toMatchObject({ name: 'BP' });
        // Stored the way the prescription pad sends a medicine: defaults filled, times in day order.
        expect(made.body.medicines[1]).toMatchObject({ name: 'Amlodipine', doseTimes: ['MORNING', 'NIGHT'], foodTiming: null, durationDays: null, instructions: '' });
        await call('POST', '', { name: 'Acidity', medicines: [{ name: 'Pantoprazole', strength: '40 mg' }] });

        const list = await call('GET', '');
        expect(list.body.sets.map((s: { name: string }) => s.name)).toEqual(['Acidity', 'BP']);

        const updated = await call('PUT', `/${made.body.id}`, { name: 'BP (new)', medicines: [...BP, { name: 'Ecosprin', strength: '75 mg' }] });
        expect(updated.status).toBe(200);
        expect(updated.body.medicines).toHaveLength(3);

        expect((await call('DELETE', `/${made.body.id}`)).status).toBe(200);
        expect((await call('GET', '')).body.sets.map((s: { name: string }) => s.name)).toEqual(['Acidity']);
    });

    it('refuses an empty set, a set with no name, and a second set with the same name', async () => {
        const { user } = await makeDoctor();
        const call = await as(user);
        expect((await call('POST', '', { name: 'BP', medicines: [] })).body.error).toBe('Add at least one medicine to the set');
        expect((await call('POST', '', { name: '  ', medicines: BP })).status).toBe(400);
        expect((await call('POST', '', { name: 'BP', medicines: BP })).status).toBe(201);
        const again = await call('POST', '', { name: 'BP', medicines: BP });
        expect(again.status).toBe(409);
        expect(again.body.error).toContain('already have a set called "BP"');
    });

    it("keeps each doctor's sets private, and shuts out anyone who is not an approved doctor", async () => {
        const a = await makeDoctor();
        const b = await makeDoctor();
        const mine = await (await as(a.user))('POST', '', { name: 'BP', medicines: BP });
        const theirs = await as(b.user);
        expect((await theirs('GET', '')).body.sets).toEqual([]);
        expect((await theirs('PUT', `/${mine.body.id}`, { name: 'Mine now', medicines: BP })).status).toBe(404);
        expect((await theirs('DELETE', `/${mine.body.id}`)).status).toBe(404);

        const pending = await makeDoctor({ status: 'PENDING' });
        expect((await (await as(pending.user))('GET', '')).status).toBe(403);
        expect((await (await as(await makeUser()))('GET', '')).status).toBe(403);
    });
});
