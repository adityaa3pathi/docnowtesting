import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => ({ prisma: {} }));
const ff = await import('./featureFlags');

type Row = { key: string; enabled: boolean; testers: { userId: string }[] };

function fakeDb(rows: Row[], admins: string[] = ['admin-1']) {
    return {
        featureFlag: { findMany: vi.fn().mockResolvedValue(rows) },
        user: {
            findMany: vi.fn(async (args: { where: { role?: string; id?: { in: string[] } } }) =>
                args.where.role === 'SUPER_ADMIN' ? admins.map((id) => ({ id })) : (args.where.id?.in ?? []).map((id) => ({ mobile: `m-${id}` }))),
        },
    } as never;
}

const off = (testers: string[] = []): Row => ({ key: 'consult', enabled: false, testers: testers.map((userId) => ({ userId })) });
const user = (id: string, role = 'USER') => ({ id, role });

beforeEach(() => ff.invalidateFeatureCache());
afterEach(() => vi.useRealTimers());

describe('the rule: enabled, or super admin, or tester', () => {
    it('off: hidden from everyone but super admins and testers', async () => {
        const db = fakeDb([off(['tester-1'])]);
        expect(await ff.isFeatureOn('consult', null, db)).toBe(false);
        expect(await ff.isFeatureOn('consult', user('someone'), db)).toBe(false);
        expect(await ff.isFeatureOn('consult', user('mgr', 'MANAGER'), db)).toBe(false);
        expect(await ff.isFeatureOn('consult', user('tester-1'), db)).toBe(true);
        expect(await ff.isFeatureOn('consult', user('boss', 'SUPER_ADMIN'), db)).toBe(true);
    });

    it('on: everyone, logged out included', async () => {
        const db = fakeDb([{ key: 'consult', enabled: true, testers: [] }]);
        expect(await ff.isFeatureOn('consult', null, db)).toBe(true);
        expect(await ff.isFeatureOn('consult', user('someone'), db)).toBe(true);
    });

    it('a flag with no row is off', async () => {
        const db = fakeDb([]);
        expect(await ff.isFeatureOn('push_campaigns', user('someone'), db)).toBe(false);
        expect(await ff.resolveFeatures(null, db)).toEqual({ consult: false, push_campaigns: false, medicines: false });
    });

    it('resolves every flag for one viewer', async () => {
        const db = fakeDb([off(['t']), { key: 'push_campaigns', enabled: true, testers: [] }]);
        expect(await ff.resolveFeatures(user('t'), db)).toEqual({ consult: true, push_campaigns: true, medicines: false });
        expect(await ff.resolveFeatures(user('x'), db)).toEqual({ consult: false, push_campaigns: true, medicines: false });
        expect(await ff.resolveFeatures(user('x', 'SUPER_ADMIN'), db)).toEqual({ consult: true, push_campaigns: true, medicines: true });
    });
});

describe('cache', () => {
    it('reads the database once per 30 s, and again at once after a write', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const db = fakeDb([off()]) as unknown as { featureFlag: { findMany: ReturnType<typeof vi.fn> } };
        await ff.isFeatureOn('consult', null, db as never);
        await ff.isFeatureOn('consult', null, db as never);
        expect(db.featureFlag.findMany).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(ff.CACHE_TTL_MS - 1);
        await ff.isFeatureOn('consult', null, db as never);
        expect(db.featureFlag.findMany).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(2);
        await ff.isFeatureOn('consult', null, db as never);
        expect(db.featureFlag.findMany).toHaveBeenCalledTimes(2);

        ff.invalidateFeatureCache();
        await ff.isFeatureOn('consult', null, db as never);
        expect(db.featureFlag.findMany).toHaveBeenCalledTimes(3);
    });

    it('a load that started before a write never puts the old answer back in the cache', async () => {
        let release!: (rows: Row[]) => void;
        const slow = new Promise<Row[]>((r) => { release = r; });
        const db = fakeDb([]) as unknown as { featureFlag: { findMany: ReturnType<typeof vi.fn> } };
        db.featureFlag.findMany.mockReturnValueOnce(slow).mockResolvedValue([{ key: 'consult', enabled: true, testers: [] }]);
        const first = ff.isFeatureOn('consult', null, db as never);
        ff.invalidateFeatureCache(); // a switch lands while the first read is in flight
        release([off()]);
        expect(await first).toBe(false);
        expect(await ff.isFeatureOn('consult', null, db as never)).toBe(true);
    });

    it('fails closed: no copy and a database error means off (super admins still pass)', async () => {
        const db = { featureFlag: { findMany: vi.fn().mockRejectedValue(new Error('down')) }, user: { findMany: vi.fn().mockResolvedValue([]) } } as never;
        expect(await ff.isFeatureOn('consult', user('t'), db)).toBe(false);
        expect(await ff.isFeatureOn('consult', user('a', 'SUPER_ADMIN'), db)).toBe(true);
    });

    it('keeps the last good copy when a refresh fails', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const db = fakeDb([{ key: 'consult', enabled: true, testers: [] }]) as unknown as { featureFlag: { findMany: ReturnType<typeof vi.fn> } };
        expect(await ff.isFeatureOn('consult', null, db as never)).toBe(true);
        vi.advanceTimersByTime(ff.CACHE_TTL_MS + 1);
        db.featureFlag.findMany.mockRejectedValueOnce(new Error('blip'));
        expect(await ff.isFeatureOn('consult', null, db as never)).toBe(true);
    });
});

describe('who background jobs act for', () => {
    it('on: everyone; off: testers plus super admins; nobody: the job skips', async () => {
        expect(await ff.featureAudience('consult', fakeDb([{ key: 'consult', enabled: true, testers: [] }]))).toEqual({ all: true });
        ff.invalidateFeatureCache();
        const a = await ff.featureAudience('consult', fakeDb([off(['t1'])], ['admin-1']));
        expect(a.all).toBe(false);
        expect(!a.all && [...a.userIds].sort()).toEqual(['admin-1', 't1']);
        ff.invalidateFeatureCache();
        expect(ff.audienceEmpty(await ff.featureAudience('consult', fakeDb([off()], [])))).toBe(true);
        // Campaigns leave super admins out, so a super admin alone never starts one.
        ff.invalidateFeatureCache();
        expect(ff.audienceEmpty(await ff.featureAudience('push_campaigns', fakeDb([off()], ['admin-1']), { superAdmins: false }))).toBe(true);
    });

    it('limits consultations to ones whose booker and doctor are both in the audience', () => {
        expect(ff.consultationScope({ all: true })).toBeUndefined();
        expect(ff.consultationScope({ all: false, userIds: ['a', 'b'] })).toEqual({ userId: { in: ['a', 'b'] }, doctor: { userId: { in: ['a', 'b'] } } });
    });

    it('message scope: skip with nobody, account ids and phones of testers otherwise, no limit when on', async () => {
        expect(await ff.consultMessageScope(fakeDb([off()], []))).toEqual({ skip: true });
        ff.invalidateFeatureCache();
        const gate = await ff.consultMessageScope(fakeDb([off(['t1'])], []));
        expect(gate.skip).toBe(false);
        if (gate.skip || !gate.scope) throw new Error('expected a scope');
        expect([...gate.scope.userIds]).toEqual(['t1']);
        expect([...gate.scope.mobiles]).toEqual(['m-t1']);
        ff.invalidateFeatureCache();
        expect(await ff.consultMessageScope(fakeDb([{ key: 'consult', enabled: true, testers: [] }]))).toEqual({ skip: false });
    });

    it('may message: anyone when on, only testers and super admins when off', async () => {
        const db = fakeDb([off(['t1'])], ['admin-1']);
        expect(await ff.consultMayMessage('t1', db)).toBe(true);
        expect(await ff.consultMayMessage('admin-1', db)).toBe(true);
        expect(await ff.consultMayMessage('real-patient', db)).toBe(false);
    });
});

describe('phone numbers', () => {
    it('accepts the usual ways of writing an Indian mobile number', () => {
        for (const m of ['9876543210', '+91 98765 43210', '919876543210', '09876543210', '98765-43210', '0091 98765 43210', '+91 098765 43210']) {
            expect(ff.normaliseMobile(m)).toBe('9876543210');
        }
        expect(ff.normaliseMobile('12345')).toBeNull();
        expect(ff.normaliseMobile('98765432101')).toBeNull();
    });
});
