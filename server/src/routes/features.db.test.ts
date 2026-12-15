/**
 * Feature flags end to end on a real database: the requireFeature gate (404, never 401/403),
 * GET /api/features, and the super-admin API with its history.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import type { AddressInfo } from 'net';
import { describeDb, makeUser, resetCommerceData, testDb } from '../test/db';
import { tokenFor, useTestJwtSecret } from '../test/http';

useTestJwtSecret();

describeDb('feature flags (real Postgres)', () => {
    let base = '';
    let close: () => Promise<void> = async () => {};
    let ff: typeof import('../services/featureFlags');

    beforeAll(async () => {
        ff = await import('../services/featureFlags');
        const { requireFeature } = await import('../middleware/requireFeature');
        const { featureRoutes, featureAdminRoutes } = await import('./features');
        const ok = Router().get('/', (_req, res) => { res.json({ ok: true }); });
        const app = express();
        app.use(cookieParser());
        app.use(express.json());
        app.use('/api/features', featureRoutes);
        app.use('/api/admin/features', featureAdminRoutes);
        app.use('/gated', requireFeature('consult'), ok);
        app.use('/either', requireFeature('consult', 'push_campaigns'), Router().get('/', (_req, res) => { res.json({ ok: true }); }));
        const server = await new Promise<import('http').Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        close = () => new Promise<void>((r) => server.close(() => r()));
    });
    afterAll(async () => {
        await close();
        await testDb.featureFlag.updateMany({ data: { enabled: false } });
        await testDb?.$disconnect();
    });
    beforeEach(async () => {
        await resetCommerceData(); // users (testers go with them)
        await testDb.featureFlagAudit.deleteMany({});
        await testDb.featureFlag.updateMany({ data: { enabled: false, updatedById: null } });
        ff.invalidateFeatureCache();
    });

    type Who = { id: string; tokenVersion: number } | null;
    async function call(method: string, path: string, who: Who = null, body?: unknown, how: 'bearer' | 'cookie' = 'bearer') {
        const headers: Record<string, string> = {};
        if (who) {
            if (how === 'bearer') headers.authorization = `Bearer ${tokenFor(who)}`;
            else headers.cookie = `docnow_access=${tokenFor(who)}`;
        }
        if (body !== undefined) headers['content-type'] = 'application/json';
        const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) as any };
    }

    it('the migration seeds both flags, off', async () => {
        const rows = await testDb.featureFlag.findMany({ orderBy: { key: 'asc' } });
        expect(rows.map((r) => [r.key, r.enabled])).toEqual([['consult', false], ['push_campaigns', false]]);
    });

    describe('requireFeature', () => {
        it('off: 404 (not 401/403) for logged out, a bad token, a user and a manager; 200 for a super admin', async () => {
            const userA = await makeUser();
            const manager = await makeUser({ role: 'MANAGER' });
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            expect((await call('GET', '/gated')).status).toBe(404);
            expect((await fetch(`${base}/gated`, { headers: { authorization: 'Bearer not-a-token' } })).status).toBe(404);
            expect((await call('GET', '/gated', userA)).status).toBe(404);
            expect((await call('GET', '/gated', manager)).status).toBe(404);
            const asAdmin = await call('GET', '/gated', admin);
            expect(asAdmin.status).toBe(200);
            expect(asAdmin.body).toEqual({ ok: true });
        });

        it('off: 200 for a tester (bearer or web cookie), until they are removed', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            const tester = await makeUser();
            expect((await call('POST', '/api/admin/features/consult/testers', admin, { mobile: tester.mobile })).status).toBe(201);
            expect((await call('GET', '/gated', tester)).status).toBe(200);
            expect((await call('GET', '/gated', tester, undefined, 'cookie')).status).toBe(200);
            expect((await call('DELETE', `/api/admin/features/consult/testers/${tester.id}`, admin)).status).toBe(200);
            expect((await call('GET', '/gated', tester)).status).toBe(404);
        });

        it('a blocked tester or one whose sessions were ended gets 404', async () => {
            const tester = await makeUser();
            await testDb.featureFlagTester.create({ data: { flagKey: 'consult', userId: tester.id } });
            ff.invalidateFeatureCache();
            const stale = { id: tester.id, tokenVersion: tester.tokenVersion };
            await testDb.user.update({ where: { id: tester.id }, data: { tokenVersion: { increment: 1 } } });
            expect((await call('GET', '/gated', stale)).status).toBe(404);
            const fresh = await testDb.user.update({ where: { id: tester.id }, data: { status: 'BLOCKED' } });
            expect((await call('GET', '/gated', fresh)).status).toBe(404);
        });

        it('on: everyone, logged out included', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            expect((await call('PUT', '/api/admin/features/consult', admin, { enabled: true })).status).toBe(200);
            expect((await call('GET', '/gated')).status).toBe(200);
            expect((await call('GET', '/gated', await makeUser())).status).toBe(200);
        });

        it('with two keys, either one being on lets the request through', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            expect((await call('GET', '/either')).status).toBe(404);
            await call('PUT', '/api/admin/features/push_campaigns', admin, { enabled: true });
            expect((await call('GET', '/either')).status).toBe(200);
        });
    });

    describe('GET /api/features', () => {
        it('logged out: all off while off; never cached by a shared cache', async () => {
            const res = await call('GET', '/api/features');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ features: { consult: false, push_campaigns: false, medicines: false } });
            expect(res.headers.get('cache-control')).toBe('private, no-store');
        });

        it('per caller: tester and super admin see consult; a bad token is just logged out', async () => {
            const tester = await makeUser();
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            await testDb.featureFlagTester.create({ data: { flagKey: 'consult', userId: tester.id } });
            ff.invalidateFeatureCache();
            expect((await call('GET', '/api/features', tester)).body.features).toEqual({ consult: true, push_campaigns: false, medicines: false });
            expect((await call('GET', '/api/features', admin)).body.features).toEqual({ consult: true, push_campaigns: true, medicines: true });
            expect((await call('GET', '/api/features', await makeUser())).body.features).toEqual({ consult: false, push_campaigns: false, medicines: false });
            const bad = await fetch(`${base}/api/features`, { headers: { authorization: 'Bearer junk' } });
            expect(bad.status).toBe(200);
            expect(await bad.json()).toEqual({ features: { consult: false, push_campaigns: false, medicines: false }, sessionRejected: true });
            expect((await call('GET', '/api/features')).body.sessionRejected).toBeUndefined();
        });

        it('on: logged out sees it', async () => {
            await testDb.featureFlag.update({ where: { key: 'consult' }, data: { enabled: true } });
            ff.invalidateFeatureCache();
            expect((await call('GET', '/api/features')).body.features.consult).toBe(true);
        });
    });

    describe('super-admin API', () => {
        it('is for super admins only', async () => {
            const userA = await makeUser();
            const manager = await makeUser({ role: 'MANAGER' });
            expect((await call('GET', '/api/admin/features')).status).toBe(401);
            expect((await call('GET', '/api/admin/features', userA)).status).toBe(403);
            expect((await call('PUT', '/api/admin/features/consult', manager, { enabled: true })).status).toBe(403);
            expect((await testDb.featureFlag.findUniqueOrThrow({ where: { key: 'consult' } })).enabled).toBe(false);
        });

        it('switches a flag, records who and old → new, and ignores a switch to the same value', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN', name: 'Asha Admin' });
            const on = await call('PUT', '/api/admin/features/consult', admin, { enabled: true });
            expect(on.body.changed).toBe(true);
            expect(on.body.flags.find((f: { key: string }) => f.key === 'consult')).toMatchObject({ enabled: true, updatedBy: { id: admin.id, name: 'Asha Admin' } });
            expect((await call('PUT', '/api/admin/features/consult', admin, { enabled: true })).body.changed).toBe(false);
            await call('PUT', '/api/admin/features/consult', admin, { enabled: false });
            const audit = await testDb.featureFlagAudit.findMany({ where: { flagKey: 'consult' }, orderBy: { createdAt: 'asc' } });
            expect(audit.map((a) => [a.action, a.oldValue, a.newValue, a.actorId])).toEqual([
                ['ENABLED', { enabled: false }, { enabled: true }, admin.id],
                ['DISABLED', { enabled: true }, { enabled: false }, admin.id],
            ]);
            const list = await call('GET', '/api/admin/features', admin);
            expect(list.body.audit.map((a: { action: string }) => a.action)).toEqual(['DISABLED', 'ENABLED']);
            expect(list.body.audit[0].actor.name).toBe('Asha Admin');
        });

        it('adds testers by phone in any usual format, refuses duplicates, unknown and blocked numbers', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            const t = await makeUser();
            const add = await call('POST', '/api/admin/features/consult/testers', admin, { mobile: `+91 ${t.mobile.slice(0, 5)} ${t.mobile.slice(5)}` });
            expect(add.status).toBe(201);
            expect(add.body.flags.find((f: { key: string }) => f.key === 'consult').testers).toMatchObject([{ userId: t.id, mobile: t.mobile }]);
            expect((await call('POST', '/api/admin/features/consult/testers', admin, { mobile: t.mobile })).status).toBe(409);
            expect((await call('POST', '/api/admin/features/consult/testers', admin, { mobile: '6000000000' })).status).toBe(404);
            expect((await call('POST', '/api/admin/features/consult/testers', admin, { mobile: '12345' })).status).toBe(400);
            const blocked = await makeUser();
            await testDb.user.update({ where: { id: blocked.id }, data: { status: 'BLOCKED' } });
            expect((await call('POST', '/api/admin/features/consult/testers', admin, { mobile: blocked.mobile })).status).toBe(400);
            expect((await call('DELETE', `/api/admin/features/consult/testers/${blocked.id}`, admin)).status).toBe(404);
            const audit = await testDb.featureFlagAudit.findMany({ where: { flagKey: 'consult' } });
            expect(audit.map((a) => [a.action, a.targetUserId])).toEqual([['TESTER_ADDED', t.id]]);
        });

        it('a tester added to one flag is not a tester of the other', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            const t = await makeUser();
            await call('POST', '/api/admin/features/push_campaigns/testers', admin, { mobile: t.mobile });
            expect((await call('GET', '/api/features', t)).body.features).toEqual({ consult: false, push_campaigns: true, medicines: false });
        });

        it('404 for an unknown flag', async () => {
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            expect((await call('PUT', '/api/admin/features/nope', admin, { enabled: true })).status).toBe(404);
            expect((await call('PUT', '/api/admin/features/consult', admin, { enabled: 'yes' })).status).toBe(400);
        });
    });

    describe('who the jobs act for', () => {
        it('off: the flag\'s testers and active super admins; on: everyone', async () => {
            const t = await makeUser();
            const admin = await makeUser({ role: 'SUPER_ADMIN' });
            await makeUser(); // a real patient
            await testDb.featureFlagTester.create({ data: { flagKey: 'consult', userId: t.id } });
            ff.invalidateFeatureCache();
            const a = await ff.featureAudience('consult', testDb);
            expect(!a.all && [...a.userIds].sort()).toEqual([admin.id, t.id].sort());
            const gate = await ff.consultMessageScope(testDb);
            expect(!gate.skip && gate.scope && [...gate.scope.mobiles].sort()).toEqual([admin.mobile, t.mobile].sort());
            await ff.setFlagEnabled('consult', true, admin.id, testDb);
            expect(await ff.featureAudience('consult', testDb)).toEqual({ all: true });
        });
    });
});
