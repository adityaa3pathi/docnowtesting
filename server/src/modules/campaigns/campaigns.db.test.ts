/**
 * P14 S1 against real Postgres: the marketing facts, audience counts, and the campaign sender
 * (snapshot, opt-out at send time, cap, quiet hours, restart, cancel, 429, expiry), receipts,
 * opens, consent history and the admin API's access rules. Ends with 1- and 50k-recipient dry runs.
 */
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { describeDb, makeConsultation, makeDoctor, makeSlot, makeUser, resetConsultData, testDb } from '../consultations/test/db';
import { serve, tokenFor, useTestJwtSecret } from '../consultations/test/http';
import type { ExpoMessage, ExpoTicket } from '../../services/expoPush';

useTestJwtSecret();

const ist = (s: string) => new Date(`${s}+05:30`);
const NOON = ist('2026-12-03T12:00:00');
const NIGHT = ist('2026-12-03T22:00:00');
const IN_A_WEEK = new Date(NOON.getTime() + 7 * 86_400_000);

function fakeExpo(fail?: (call: number, msgs: ExpoMessage[]) => void | Promise<void>) {
    const sent: ExpoMessage[] = [];
    let calls = 0;
    let n = 0;
    const send = async (msgs: ExpoMessage[]): Promise<ExpoTicket[]> => {
        calls++;
        if (fail) await fail(calls, msgs);
        sent.push(...msgs);
        return msgs.map(() => ({ status: 'ok' as const, id: `tk-${++n}-${randomUUID().slice(0, 8)}` }));
    };
    return { sent, send, calls: () => calls };
}

/** These suites test the sender itself; the push_campaigns flag's gate has its own tests (featureFlags.db.test.ts). */
const EVERYONE = { all: true } as const;

describeDb('push campaigns (real Postgres)', () => {
    let audienceMod: typeof import('./campaigns.audience');
    let facts: typeof import('./campaigns.facts');
    let sender: typeof import('./campaigns.sender');
    let service: typeof import('./campaigns.service');
    let receipts: typeof import('./campaigns.receipts');
    let adminApp: { url: string; close: () => Promise<void> };
    let userApp: { url: string; close: () => Promise<void> };

    beforeAll(async () => {
        audienceMod = await import('./campaigns.audience');
        facts = await import('./campaigns.facts');
        sender = await import('./campaigns.sender');
        service = await import('./campaigns.service');
        receipts = await import('./campaigns.receipts');
        const routes = await import('./campaigns.routes');
        adminApp = await serve('/admin/push-campaigns', routes.pushCampaignAdminRoutes);
        userApp = await serve('/notifications', routes.notificationRoutes);
    });
    afterAll(async () => {
        await adminApp?.close();
        await userApp?.close();
        await testDb?.$disconnect();
    });
    beforeEach(async () => {
        await resetConsultData();
        await testDb.$executeRawUnsafe('TRUNCATE "PushCampaignDelivery", "PushCampaign", "PushTicket", "UserMarketingFacts", "PincodeCity", "SavedAudience", "NotificationConsentEvent", "NotificationPreference"');
        await testDb.$executeRawUnsafe(`DELETE FROM "User" WHERE "mobile" LIKE '6%'`);
        await testDb.systemConfig.deleteMany({ where: { key: 'push_campaigns' } });
    });

    async function call(app: { url: string }, method: string, path: string, user: { id: string }, body?: unknown) {
        const u = await testDb.user.findUniqueOrThrow({ where: { id: user.id } });
        const res = await fetch(`${app.url}${path}`, {
            method,
            headers: { authorization: `Bearer ${tokenFor(u)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    }

    /** A patient as the facts table would hold them; `phone` registers an app of that version. */
    async function person(o: { phone?: string | null; offers?: boolean; updates?: boolean; facts?: Record<string, unknown> } = {}) {
        const u = await makeUser();
        await testDb.userMarketingFacts.create({ data: { userId: u.id, mobile: u.mobile, role: 'USER', active: true, signedUpAt: new Date('2026-01-01'), refreshedAt: NOON, ...(o.facts ?? {}) } });
        const version = o.phone === undefined ? '1.1.0' : o.phone;
        if (version) await testDb.pushToken.create({ data: { userId: u.id, token: `ExponentPushToken[${randomUUID()}]`, platform: 'android', appVersion: version, appVersionCode: audienceMod.versionCode(version) } });
        if (o.offers !== undefined || o.updates !== undefined) {
            await testDb.notificationPreference.create({ data: { userId: u.id, promotionalOptIn: o.offers ?? false, updatesOn: o.updates ?? true } });
        }
        return u;
    }

    /** A campaign straight into SCHEDULED (the service path is tested on its own below). */
    async function scheduled(mobiles: string[], o: { kind?: 'PROMOTIONAL' | 'SERVICE'; at?: Date; expiresAt?: Date; audience?: object } = {}) {
        return testDb.pushCampaign.create({
            data: {
                name: 'Test', kind: o.kind ?? 'PROMOTIONAL', title: 'Winter checkup offer', body: 'Full body checkup at 30% off this week.', link: 'home',
                audience: { mobiles, ...(o.audience ?? {}) }, status: 'SCHEDULED', scheduledFor: o.at ?? NOON, expiresAt: o.expiresAt ?? IN_A_WEEK,
                createdById: randomUUID(), textVersion: 1, testedVersion: 1,
            },
        });
    }

    const run = (send: ReturnType<typeof fakeExpo>['send'], at = NOON) => sender.runCampaignSender({ db: testDb, now: () => at, send, audience: EVERYONE });
    const deliveries = (campaignId: string) => testDb.pushCampaignDelivery.findMany({ where: { campaignId }, orderBy: { userId: 'asc' } });

    describe('marketing facts', () => {
        it('keeps only account, order and app facts, with the city from the pincode', async () => {
            const u = await makeUser();
            await testDb.user.update({ where: { id: u.id }, data: { gender: 'Female', age: 50 } });
            const self = await testDb.patient.create({ data: { userId: u.id, name: 'Asha', relation: 'Self', age: 50, gender: 'F' } });
            await testDb.patient.create({ data: { userId: u.id, name: 'Kamla', relation: 'Mother', age: 66, gender: 'F' } });
            const pkg = await testDb.catalogItem.create({ data: { partnerCode: `PKG-${randomUUID().slice(0, 6)}`, name: 'Full Body Checkup', type: 'PACKAGE', partnerPrice: 900, displayPrice: 1500 } });
            const yearAgo = new Date(NOON.getTime() - 365 * 86_400_000);
            const booking = (paymentStatus: 'CONFIRMED' | 'INITIATED', at: Date, code: string, name: string) => testDb.booking.create({
                data: { userId: u.id, status: 'BOOKED', slotDate: '2026-01-01', slotTime: '08:00', totalAmount: 1500, paymentStatus, paidAt: at, createdAt: at, addressPincode: '226010',
                    items: { create: [{ patientId: self.id, testCode: code, testName: name, price: 1500 }] } },
            });
            await booking('CONFIRMED', yearAgo, pkg.partnerCode, pkg.name);
            await booking('CONFIRMED', new Date(NOON.getTime() - 30 * 86_400_000), 'THYRO-1', 'Thyroid Profile');
            await booking('INITIATED', NOON, 'HIV-1', 'HIV Test'); // not paid: not counted
            const cart = await testDb.cart.create({ data: { userId: u.id, lastActivityAt: new Date(NOON.getTime() - 5 * 3600_000) } });
            await testDb.cartItem.create({ data: { cartId: cart.id, testCode: 'X', testName: 'Vitamin D', price: 500 } });
            await testDb.wallet.create({ data: { userId: u.id, balance: 150.5 } });
            await testDb.user.update({ where: { id: (await makeUser()).id }, data: { referredById: u.id } });
            await testDb.pincodeCity.create({ data: { pincode: '226010', city: 'Lucknow', district: 'Lucknow', state: 'Uttar Pradesh', found: true } });
            const doctor = await makeDoctor();
            const slot = await makeSlot(doctor.profile.id, -600, 'BOOKED');
            await makeConsultation({ userId: u.id, patientId: self.id, doctorId: doctor.profile.id, slotId: slot.id, startsAt: slot.startsAt, status: 'COMPLETED' });

            expect(await facts.refreshMarketingFacts({ db: testDb, userIds: [u.id], now: NOON })).toBe(1);
            const f = await testDb.userMarketingFacts.findUniqueOrThrow({ where: { userId: u.id } });
            expect(f).toMatchObject({
                active: true, role: 'USER', paidLabOrders: 2, paidConsults: 1, cartItems: 1, walletPaise: 15050, hasReferred: true,
                familyCount: 1, hasFamily60: true, ageBand: '45-59', gender: 'FEMALE', pincode: '226010', city: 'Lucknow', fromManager: false, referredSignup: false,
            });
            expect(f.lastPackageAt?.toISOString()).toBe(yearAgo.toISOString());
            // What was tested never reaches the facts.
            expect(JSON.stringify(f)).not.toMatch(/Thyroid|HIV|Vitamin|THYRO/);
            // The "yearly checkup due" filter finds them; blocking the account drops them.
            const count = (a: object) => service.countAudience('SERVICE', { mobiles: [u.mobile], ...a }, NOON, testDb);
            expect((await count({ checkupDue: true })).matching).toBe(1);
            expect((await count({ service: ['BOTH'] })).matching).toBe(1);
            expect((await count({ service: ['LAB_ONLY'] })).matching).toBe(0);
            await testDb.user.update({ where: { id: u.id }, data: { status: 'BLOCKED' } });
            await facts.refreshMarketingFacts({ db: testDb, now: NOON });
            expect((await count({})).matching).toBe(0);
            // A deleted account has no facts row at all.
            await testDb.user.update({ where: { id: u.id }, data: { deletedAt: NOON } });
            await facts.refreshMarketingFacts({ db: testDb, userIds: [u.id], now: NOON });
            expect(await testDb.userMarketingFacts.count({ where: { userId: u.id } })).toBe(0);
        });

        it('looks a pincode up once, retries a failed lookup with backoff, then gives up', async () => {
            const a = await person({ facts: { pincode: '110001' } });
            const b = await person({ facts: { pincode: '999999' } });
            const calls: string[] = [];
            const lookup = async (p: string) => { calls.push(p); return p === '110001' ? { city: 'New Delhi', district: 'Central Delhi', state: 'Delhi' } : ('ERROR' as const); };
            const fill = (at: Date) => facts.fillPincodeCities({ db: testDb, lookup, now: at });
            expect(await fill(NOON)).toMatchObject({ looked: 2, found: 1, failed: 1 });
            expect((await testDb.userMarketingFacts.findUniqueOrThrow({ where: { userId: a.id } })).city).toBe('New Delhi');
            // Not again within the hour; again after it.
            await fill(new Date(NOON.getTime() + 30 * 60_000));
            expect(calls.sort()).toEqual(['110001', '999999']);
            let at = NOON.getTime();
            for (let i = 0; i < 10; i++) { at += 9 * 3600_000; await fill(new Date(at)); }
            expect(calls.filter((c) => c === '999999')).toHaveLength(facts.PINCODE_MAX_ATTEMPTS);
            expect(await testDb.pincodeCity.findUniqueOrThrow({ where: { pincode: '999999' } })).toMatchObject({ found: false, attempts: 5, retryAt: null });
            expect((await testDb.userMarketingFacts.findUniqueOrThrow({ where: { userId: b.id } })).city).toBeNull();
        });
    });

    describe('audience counts', () => {
        it('separates matching, has the app (new enough) and accepts this kind of message', async () => {
            const yes = await person({ offers: true });
            const no = await person({ offers: false });
            const old = await person({ phone: '1.0.0', offers: true });
            const none = await person({ phone: null, offers: true });
            const staff = await person({ offers: true, facts: { role: 'SUPER_ADMIN' } });
            const mobiles = [yes, no, old, none, staff].map((u) => u.mobile);
            expect(await service.countAudience('PROMOTIONAL', { mobiles }, NOON, testDb)).toEqual({ matching: 4, withApp: 2, reachable: 1 });
            expect(await service.countAudience('SERVICE', { mobiles }, NOON, testDb)).toEqual({ matching: 4, withApp: 2, reachable: 2 });
            await testDb.notificationPreference.update({ where: { userId: no.id }, data: { updatesOn: false } });
            expect((await service.countAudience('SERVICE', { mobiles }, NOON, testDb)).reachable).toBe(1);
        });

        it('compares times to the hour whatever the database time zone (abandoned cart: 2 h to 7 days)', async () => {
            const h = 3600_000;
            const recent = await person({ facts: { cartItems: 2, cartActiveAt: new Date(NOON.getTime() - 1 * h) } });
            const due = await person({ facts: { cartItems: 2, cartActiveAt: new Date(NOON.getTime() - 3 * h) } });
            const old = await person({ facts: { cartItems: 2, cartActiveAt: new Date(NOON.getTime() - 8 * 24 * h) } });
            const r = await testDb.$queryRaw<{ userId: string }[]>(audienceMod.recipientsSql({ kind: 'SERVICE', audience: audienceMod.audienceSchema.parse({ abandonedCart: true, mobiles: [recent, due, old].map((u) => u.mobile) }), minAppCode: 0, now: NOON }));
            expect(r.map((x) => x.userId)).toEqual([due.id]);
        });

        it('leaves out people who paid in the last 7 days unless switched off', async () => {
            const paid = await person({ offers: true, facts: { lastPaidAt: new Date(NOON.getTime() - 2 * 86_400_000), paidLabOrders: 1 } });
            expect((await service.countAudience('PROMOTIONAL', { mobiles: [paid.mobile] }, NOON, testDb)).matching).toBe(0);
            expect((await service.countAudience('PROMOTIONAL', { mobiles: [paid.mobile], excludeRecentPayers: false }, NOON, testDb)).matching).toBe(1);
        });
    });

    describe('the campaign lifecycle', () => {
        it('needs a test send and the shown count, then sends once to each person on the offers channel', async () => {
            const admin = await makeUser('SUPER_ADMIN');
            await testDb.pushToken.create({ data: { userId: admin.id, token: `ExponentPushToken[${randomUUID()}]`, platform: 'ios' } });
            const a = await person({ offers: true });
            const b = await person({ offers: true });
            const c = await service.createDraft({
                name: 'Winter', kind: 'PROMOTIONAL', title: 'Winter checkup', body: '30% off full body checkups', link: 'home',
                audience: audienceMod.audienceSchema.parse({ mobiles: [a.mobile, b.mobile] }), expiresAt: IN_A_WEEK,
            }, admin.id, NOON, testDb);

            await expect(service.scheduleCampaign(c.id, { confirmCount: 2 }, admin.id, NOON, testDb)).rejects.toThrow(/test to your phone/);
            const phone = fakeExpo();
            expect(await service.sendTest(c.id, admin.id, NOON, testDb, phone.send)).toEqual({ phones: 1 });
            expect(phone.sent[0]).toMatchObject({ title: 'Winter checkup', channelId: 'offers', data: { url: 'docnow://home', channelId: 'offers' } });
            expect(phone.sent[0].sound).toBeUndefined();

            // Editing the text needs another test.
            await service.updateDraft(c.id, { body: '35% off full body checkups' }, NOON, testDb);
            await expect(service.scheduleCampaign(c.id, { confirmCount: 2 }, admin.id, NOON, testDb)).rejects.toThrow(/test to your phone/);
            await service.sendTest(c.id, admin.id, NOON, testDb, phone.send);

            await expect(service.scheduleCampaign(c.id, { confirmCount: 3 }, admin.id, NOON, testDb)).rejects.toMatchObject({ status: 409, extra: { count: { reachable: 2 } } });
            const s = await service.scheduleCampaign(c.id, { confirmCount: 2 }, admin.id, NOON, testDb);
            expect(s.campaign.status).toBe('SCHEDULED');
            await expect(service.updateDraft(c.id, { title: 'x' }, NOON, testDb)).rejects.toThrow(/cannot be edited/);

            const expo = fakeExpo();
            await run(expo.send);
            await run(expo.send);
            expect(expo.sent).toHaveLength(2);
            expect(new Set(expo.sent.map((m) => m.to)).size).toBe(2);
            expect(expo.sent[0]).toMatchObject({ body: '35% off full body checkups', channelId: 'offers', priority: 'normal', data: { kind: 'campaign', campaignId: c.id } });
            const rows = await deliveries(c.id);
            expect(rows.map((r) => r.status)).toEqual(['SENT', 'SENT']);
            expect(rows.every((r) => r.ticketIds.length === 1)).toBe(true);
            expect(new Set(expo.sent.map((m) => (m.data as { deliveryId: string }).deliveryId))).toEqual(new Set(rows.map((r) => r.id)));
            const after = await service.campaignDetail(c.id, testDb);
            expect(after).toMatchObject({ status: 'SENT', recipientCount: 2, stats: { sent: 2, skipped: 0 } });
            expect(await testDb.pushTicket.count({ where: { deliveryId: { in: rows.map((r) => r.id) } } })).toBe(2);
        });

        it('checks opt-out, account and phone again at send time', async () => {
            const stays = await person({ offers: true });
            const optsOut = await person({ offers: true });
            const blocked = await person({ offers: true });
            const uninstalls = await person({ offers: true });
            const c = await scheduled([stays, optsOut, blocked, uninstalls].map((u) => u.mobile));
            await sender.startDueCampaigns(testDb, (await import('./campaigns.config')).DEFAULT_CAMPAIGN_SETTINGS, NOON);
            expect(await testDb.pushCampaignDelivery.count({ where: { campaignId: c.id } })).toBe(4);
            await testDb.notificationPreference.update({ where: { userId: optsOut.id }, data: { promotionalOptIn: false } });
            await testDb.user.update({ where: { id: blocked.id }, data: { status: 'BLOCKED' } });
            await testDb.pushToken.deleteMany({ where: { userId: uninstalls.id } });
            const expo = fakeExpo();
            await run(expo.send);
            expect(expo.sent).toHaveLength(1);
            const by = new Map((await deliveries(c.id)).map((d) => [d.userId, d]));
            expect(by.get(stays.id)?.status).toBe('SENT');
            expect(by.get(optsOut.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'OPTED_OUT' });
            expect(by.get(blocked.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'INACTIVE' });
            expect(by.get(uninstalls.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_APP' });
        });

        it('caps offers at 1 a day and 3 a week, but not service updates', async () => {
            const u = await person({ offers: true });
            const first = await scheduled([u.mobile]);
            const expo = fakeExpo();
            await run(expo.send);
            expect(await testDb.pushCampaign.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: 'SENT' });
            const second = await scheduled([u.mobile], { at: new Date(NOON.getTime() + 3600_000) });
            await run(expo.send, new Date(NOON.getTime() + 3600_000));
            expect((await deliveries(second.id))[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'CAPPED' });
            const service_ = await scheduled([u.mobile], { kind: 'SERVICE', at: new Date(NOON.getTime() + 3600_000) });
            await run(expo.send, new Date(NOON.getTime() + 3600_000));
            expect((await deliveries(service_.id))[0].status).toBe('SENT');
            // Next IST day: allowed again.
            const tomorrow = new Date(NOON.getTime() + 86_400_000);
            const third = await scheduled([u.mobile], { at: tomorrow });
            await run(expo.send, tomorrow);
            expect((await deliveries(third.id))[0].status).toBe('SENT');
        });

        it('holds offers during quiet hours (snapshot taken when they really start); service updates go', async () => {
            const u = await person({ offers: true });
            const offer = await scheduled([u.mobile], { at: NIGHT });
            const update = await scheduled([u.mobile], { kind: 'SERVICE', at: NIGHT });
            const expo = fakeExpo();
            await run(expo.send, NIGHT);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe('SCHEDULED');
            expect(await testDb.pushCampaignDelivery.count({ where: { campaignId: offer.id } })).toBe(0);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: update.id } })).status).toBe('SENT');
            await run(expo.send, ist('2026-12-04T09:00:00'));
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe('SENT');
            expect(expo.sent.map((m) => m.channelId)).toEqual(['updates', 'offers']);
        });

        it('lets service updates through at night even behind 10 waiting offers', async () => {
            const u = await person({ offers: true });
            for (let i = 0; i < 10; i++) await scheduled([u.mobile], { at: new Date(NIGHT.getTime() - (i + 1) * 60_000) });
            const update = await scheduled([u.mobile], { kind: 'SERVICE', at: NIGHT });
            await run(fakeExpo().send, NIGHT);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: update.id } })).status).toBe('SENT');
        });

        it('skips someone who paid in the last 7 days even before the facts catch up', async () => {
            const u = await person({ offers: true });
            await testDb.booking.create({ data: { userId: u.id, status: 'BOOKED', slotDate: '2026-12-02', slotTime: '08:00', totalAmount: 900, paymentStatus: 'CONFIRMED', paidAt: new Date(NOON.getTime() - 86_400_000) } });
            const c = await scheduled([u.mobile]);
            const expo = fakeExpo();
            await run(expo.send);
            expect(expo.sent).toHaveLength(0);
            expect((await deliveries(c.id))[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'RECENTLY_PAID' });
            // Switched off for this campaign: it goes.
            const d = await scheduled([u.mobile], { audience: { excludeRecentPayers: false }, at: new Date(NOON.getTime() + 60_000) });
            await run(expo.send, new Date(NOON.getTime() + 60_000));
            expect((await deliveries(d.id))[0].status).toBe('SENT');
        });

        it('refuses an edit that lands after the draft was scheduled', async () => {
            const admin = await makeUser('SUPER_ADMIN');
            const u = await person({ offers: true });
            const c = await testDb.pushCampaign.create({ data: { name: 'Race', kind: 'PROMOTIONAL', title: 'Tested', body: 'Tested text', link: 'home', audience: { mobiles: [u.mobile] }, expiresAt: IN_A_WEEK, createdById: admin.id, textVersion: 1, testedVersion: 1 } });
            const draftCopy = await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } });
            await service.scheduleCampaign(c.id, { confirmCount: 1 }, admin.id, NOON, testDb);
            // The edit read the campaign while it was still a draft.
            const stale = new Proxy(testDb, { get: (t, k) => k === 'pushCampaign'
                ? new Proxy(t.pushCampaign, { get: (d, m) => (m === 'findUnique' ? async () => draftCopy : (d as any)[m].bind(d)) })
                : (t as any)[k] });
            await expect(service.updateDraft(c.id, { title: 'Untested' }, NOON, stale)).rejects.toMatchObject({ status: 409 });
            expect(await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: 'SCHEDULED', title: 'Tested', textVersion: 1 });
        });

        it('never resends a row claimed by a run that died, and closes it later', async () => {
            const a = await person({ offers: true });
            const b = await person({ offers: true });
            const c = await scheduled([a.mobile, b.mobile]);
            await sender.startDueCampaigns(testDb, (await import('./campaigns.config')).DEFAULT_CAMPAIGN_SETTINGS, NOON);
            // A run claimed a's row and crashed before sending.
            await testDb.pushCampaignDelivery.updateMany({ where: { campaignId: c.id, userId: a.id }, data: { claimedAt: NOON } });
            const expo = fakeExpo();
            await run(expo.send, new Date(NOON.getTime() + 60_000));
            expect(expo.sent).toHaveLength(1);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SENDING');
            await run(expo.send, new Date(NOON.getTime() + 11 * 60_000));
            expect(expo.sent).toHaveLength(1);
            const rows = new Map((await deliveries(c.id)).map((d) => [d.userId, d]));
            expect(rows.get(a.id)).toMatchObject({ status: 'FAILED', skipReason: 'INTERRUPTED' });
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SENT');
        });

        it('expires: what is left is skipped, and a campaign due after its expiry fails', async () => {
            const u = await person({ offers: true });
            const late = await scheduled([u.mobile], { expiresAt: new Date(NOON.getTime() - 60_000), at: new Date(NOON.getTime() - 3600_000) });
            await run(fakeExpo().send);
            expect(await testDb.pushCampaign.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ status: 'FAILED' });
            const c = await scheduled([u.mobile], { expiresAt: new Date(NOON.getTime() + 60_000), kind: 'SERVICE' });
            await sender.startDueCampaigns(testDb, (await import('./campaigns.config')).DEFAULT_CAMPAIGN_SETTINGS, NOON);
            await run(fakeExpo().send, new Date(NOON.getTime() + 120_000));
            expect((await deliveries(c.id))[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'EXPIRED' });
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SENT');
        });
    });

    /** `n` opted-in patients with a phone, made in bulk; returns their mobiles. */
    async function crowd(n: number): Promise<string[]> {
        await testDb.$executeRaw`
            INSERT INTO "User" ("id", "mobile", "updatedAt") SELECT gen_random_uuid()::text, '6' || lpad(g::text, 9, '0'), now() FROM generate_series(1, ${n}) g`;
        await testDb.$executeRaw`
            INSERT INTO "UserMarketingFacts" ("userId", "mobile", "role", "active", "signedUpAt", "refreshedAt")
            SELECT u."id", u."mobile", 'USER', true, '2026-01-01', now() FROM "User" u WHERE u."mobile" LIKE '6%'`;
        await testDb.$executeRaw`
            INSERT INTO "PushToken" ("id", "userId", "token", "platform", "appVersion", "appVersionCode", "updatedAt")
            SELECT gen_random_uuid()::text, u."id", 'ExponentPushToken[' || u."mobile" || ']', 'android', '1.1.0', 1001000, now() FROM "User" u WHERE u."mobile" LIKE '6%'`;
        await testDb.$executeRaw`
            INSERT INTO "NotificationPreference" ("userId", "promotionalOptIn", "updatedAt") SELECT u."id", true, now() FROM "User" u WHERE u."mobile" LIKE '6%'`;
        return (await testDb.user.findMany({ where: { mobile: { startsWith: '6' } }, select: { mobile: true } })).map((u) => u.mobile);
    }

    describe('cancel and rate limits', () => {
        it('cancel mid-send stops at the next batch', async () => {
            const mobiles = await crowd(600);
            const c = await scheduled(mobiles);
            const admin = await makeUser('SUPER_ADMIN');
            const expo = fakeExpo(async (call) => {
                if (call === 1) await service.cancelCampaign(c.id, admin.id, NOON, testDb);
            });
            await run(expo.send);
            const counts = await testDb.pushCampaignDelivery.groupBy({ by: ['status', 'skipReason'], where: { campaignId: c.id }, _count: true });
            // The first batch (500) was already claimed and finishes; the other 100 never go.
            expect(counts.find((x) => x.status === 'SENT')?._count).toBe(sender.BATCH_SIZE);
            expect(counts.find((x) => x.skipReason === 'CANCELLED')?._count).toBe(600 - sender.BATCH_SIZE);
            expect(expo.sent).toHaveLength(sender.BATCH_SIZE);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('CANCELLED');
        });

        it('on 429 releases the batch and sends it on the next run', async () => {
            const mobiles = await crowd(150);
            const c = await scheduled(mobiles);
            let limited = true;
            const expo = fakeExpo((call) => {
                if (call === 2 && limited) { limited = false; throw Object.assign(new Error('Too many requests'), { response: { status: 429 } }); }
            });
            const first = await run(expo.send);
            expect(first.rateLimited).toBe(true);
            expect(expo.sent).toHaveLength(100);
            expect(await testDb.pushCampaignDelivery.count({ where: { campaignId: c.id, status: 'QUEUED', claimedAt: null } })).toBe(50);
            await run(expo.send, new Date(NOON.getTime() + 60_000));
            expect(expo.sent).toHaveLength(150);
            expect(new Set(expo.sent.map((m) => m.to)).size).toBe(150);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SENT');
        });
    });

    describe('receipts and opens', () => {
        it('deletes uninstalled phones and marks deliveries delivered', async () => {
            const a = await person({ offers: true });
            const b = await person({ offers: true });
            const c = await scheduled([a.mobile, b.mobile]);
            const expo = fakeExpo();
            await run(expo.send);
            const tickets = await testDb.pushTicket.findMany();
            const bToken = (await testDb.pushToken.findFirstOrThrow({ where: { userId: b.id } })).token;
            const r = await receipts.checkPushReceipts({
                // Tickets are stamped with the real clock, so the receipts run uses it too.
                db: testDb, now: new Date(Date.now() + 20 * 60_000),
                getReceipts: async (ids) => Object.fromEntries(ids.map((id) => [id, tickets.find((t) => t.id === id)!.token === bToken
                    ? { status: 'error' as const, details: { error: 'DeviceNotRegistered' } } : { status: 'ok' as const }])),
            });
            expect(r).toMatchObject({ checked: 2, ok: 1, errors: 1, deadTokens: 1 });
            expect(await testDb.pushToken.count({ where: { userId: b.id } })).toBe(0);
            const by = new Map((await deliveries(c.id)).map((d) => [d.userId, d]));
            expect(by.get(a.id)?.receiptStatus).toBe('ok');
            expect(by.get(b.id)?.receiptStatus).toBe('DeviceNotRegistered');
            expect((await service.campaignDetail(c.id, testDb)).stats).toMatchObject({ sent: 2, delivered: 1 });
        });

        it('records a tap once, and only from the recipient', async () => {
            const a = await person({ offers: true });
            const other = await person();
            const c = await scheduled([a.mobile]);
            await run(fakeExpo().send);
            const [d] = await deliveries(c.id);
            expect((await call(userApp, 'POST', '/notifications/opened', other, { deliveryId: d.id })).status).toBe(204);
            expect((await testDb.pushCampaignDelivery.findUniqueOrThrow({ where: { id: d.id } })).openedAt).toBeNull();
            expect((await call(userApp, 'POST', '/notifications/opened', a, { deliveryId: d.id })).status).toBe(204);
            const opened = (await testDb.pushCampaignDelivery.findUniqueOrThrow({ where: { id: d.id } })).openedAt;
            expect(opened).not.toBeNull();
            await call(userApp, 'POST', '/notifications/opened', a, { deliveryId: d.id });
            expect((await testDb.pushCampaignDelivery.findUniqueOrThrow({ where: { id: d.id } })).openedAt).toEqual(opened);
        });
    });

    describe('consent', () => {
        it('starts with offers off, and keeps every change as history', async () => {
            const u = await makeUser();
            expect((await call(userApp, 'GET', '/notifications/preferences', u)).body).toEqual({ offers: false, updates: true, offersSince: null });
            const on = await call(userApp, 'PUT', '/notifications/preferences', u, { offers: true, source: 'after-first-order', appVersion: '1.1.0' });
            expect(on.body).toMatchObject({ offers: true, updates: true });
            await call(userApp, 'PUT', '/notifications/preferences', u, { offers: true, source: 'profile' });
            await call(userApp, 'PUT', '/notifications/preferences', u, { offers: false, updates: false, source: 'profile' });
            const events = await testDb.notificationConsentEvent.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'asc' } });
            expect(events.map((e) => [e.topic, e.value, e.source])).toEqual([
                ['OFFERS', true, 'after-first-order'], ['OFFERS', false, 'profile'], ['UPDATES', false, 'profile'],
            ]);
            expect(events[0].appVersion).toBe('1.1.0');
            expect((await call(userApp, 'PUT', '/notifications/preferences', u, { source: 'profile' })).status).toBe(400);
        });
    });

    describe('admin API', () => {
        it('is for super admins only, and audits each write', async () => {
            const manager = await makeUser();
            await testDb.user.update({ where: { id: manager.id }, data: { role: 'MANAGER' } });
            const admin = await makeUser('SUPER_ADMIN');
            const draft = { name: 'Camp', kind: 'SERVICE', title: 'Lab closed on 25 Dec', body: 'Home collection resumes on 26 Dec.', link: 'tests', audience: {}, expiresAt: IN_A_WEEK.toISOString() };
            expect((await call(adminApp, 'GET', '/admin/push-campaigns', manager)).status).toBe(403);
            expect((await call(adminApp, 'POST', '/admin/push-campaigns', manager, draft)).status).toBe(403);
            const created = await call(adminApp, 'POST', '/admin/push-campaigns', admin, { ...draft, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
            expect(created.status).toBe(201);
            expect(await testDb.adminAuditLog.count({ where: { targetId: created.body.id, action: 'PUSH_CAMPAIGN_CREATE' } })).toBe(1);
            expect((await call(adminApp, 'POST', '/admin/push-campaigns', admin, { ...draft, link: 'https://example.com' })).status).toBe(400);
            expect((await call(adminApp, 'POST', '/admin/push-campaigns', admin, { ...draft, kind: 'PROMOTIONAL', audience: { role: 'DOCTORS' }, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })).body.error).toMatch(/service updates only/);
            expect((await call(adminApp, 'POST', '/admin/push-campaigns', admin, { ...draft, title: 'x'.repeat(51) })).status).toBe(400);
        });

        it('gives the composer its links, settings, cities, promo codes and camps', async () => {
            const admin = await makeUser('SUPER_ADMIN');
            const promo = await testDb.promoCode.create({ data: { code: `P14${randomUUID().slice(0, 6).toUpperCase()}`, discountType: 'FLAT', discountValue: 50 } });
            const camp = await testDb.camp.create({
                data: { name: 'Aliganj camp', location: 'Park', city: 'Lucknow', pincode: '226024', startDate: NOON, endDate: IN_A_WEEK, price: 299, familyPrice: 499 },
            });
            const r = await call(adminApp, 'GET', '/admin/push-campaigns/options', admin);
            expect(r.status).toBe(200);
            expect(r.body.links).toHaveProperty('home');
            expect(r.body.settings).toMatchObject({ dailyCap: expect.any(Number) });
            expect(r.body.promos).toContainEqual({ id: promo.id, code: promo.code, isActive: true });
            expect(r.body.camps).toContainEqual(expect.objectContaining({ id: camp.id, name: 'Aliganj camp', city: 'Lucknow' }));
        });
    });

    describe('push_campaigns flag off', () => {
        it('with no testers nothing moves: the campaign waits and nobody is skipped or sent', async () => {
            const u = await person({ offers: true });
            const c = await scheduled([u.mobile]);
            const expo = fakeExpo();
            await sender.runCampaignSender({ db: testDb, now: () => NOON, send: expo.send, audience: { all: false, userIds: [] } });
            expect(expo.sent).toHaveLength(0);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SCHEDULED');
            expect(await deliveries(c.id)).toHaveLength(0);
        });

        it('with testers only they get it; everyone else in the audience is skipped as NOT_TESTER', async () => {
            const tester = await person({ offers: true });
            const other = await person({ offers: true });
            const c = await scheduled([tester.mobile, other.mobile]);
            const expo = fakeExpo();
            await sender.runCampaignSender({ db: testDb, now: () => NOON, send: expo.send, audience: { all: false, userIds: [tester.id] } });
            expect(expo.sent).toHaveLength(1);
            const rows = await deliveries(c.id);
            expect(rows.find((r) => r.userId === tester.id)?.status).toBe('SENT');
            expect(rows.find((r) => r.userId === other.id)).toMatchObject({ status: 'SKIPPED', skipReason: 'NOT_TESTER' });
        });

        it('reads the flag itself: seeded off with no testers, a super admin existing does not start the campaign', async () => {
            await makeUser('SUPER_ADMIN');
            const { invalidateFeatureCache } = await import('../../services/featureFlags');
            invalidateFeatureCache();
            const u = await person({ offers: true });
            const c = await scheduled([u.mobile]);
            const expo = fakeExpo();
            await sender.runCampaignSender({ db: testDb, now: () => NOON, send: expo.send });
            expect(expo.sent).toHaveLength(0);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SCHEDULED');
            expect(await deliveries(c.id)).toHaveLength(0);
        });
    });

    describe('dry runs (fake sender)', () => {
        it('one recipient', async () => {
            const u = await person({ offers: true });
            const c = await scheduled([u.mobile]);
            const expo = fakeExpo();
            await run(expo.send);
            expect(expo.sent).toHaveLength(1);
            expect((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('SENT');
        });

        it('50,000 recipients: each gets exactly one push, 100 per request', async () => {
            await crowd(50_000);
            const c = await testDb.pushCampaign.create({
                data: { name: 'Big', kind: 'PROMOTIONAL', title: 'Offer', body: 'Offer', link: 'home', audience: {}, status: 'SCHEDULED', scheduledFor: NOON, expiresAt: IN_A_WEEK, createdById: randomUUID() },
            });
            const expo = fakeExpo();
            const sizes: number[] = [];
            const send = async (m: ExpoMessage[]) => { sizes.push(m.length); return expo.send(m); };
            for (let i = 0; i < 20; i++) {
                await sender.runCampaignSender({ db: testDb, now: () => new Date(NOON.getTime() + i * 60_000), send, audience: EVERYONE });
                if ((await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } })).status === 'SENT') break;
            }
            const done = await testDb.pushCampaign.findUniqueOrThrow({ where: { id: c.id } });
            expect(done.status).toBe('SENT');
            expect(done.recipientCount).toBeGreaterThanOrEqual(50_000);
            expect(new Set(expo.sent.map((m) => m.to)).size).toBe(expo.sent.length);
            expect(Math.max(...sizes)).toBe(100);
            expect(await testDb.pushCampaignDelivery.count({ where: { campaignId: c.id, status: 'SENT' } })).toBe(done.recipientCount);
        }, 600_000);
    });
});
