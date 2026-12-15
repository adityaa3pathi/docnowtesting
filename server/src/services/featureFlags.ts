/**
 * Feature flags for dark launches. A flag that is OFF hides its feature from everyone except
 * super admins and the flag's testers; ON shows it to everyone. A key with no row is OFF.
 *
 * Reads come from a per-process snapshot refreshed every 30 s and dropped on every write, so a
 * switch made here applies at once in this process and within 30 s in any other API process.
 * If the snapshot can't be loaded and none is cached, every flag reads as OFF (fail closed).
 */
import { Prisma, PrismaClient, Role } from '@prisma/client';
import { prisma } from '../db';
import { logger } from '../utils/logger';

export const FEATURE_KEYS = ['consult', 'push_campaigns', 'medicines'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export const isFeatureKey = (k: string): k is FeatureKey => (FEATURE_KEYS as readonly string[]).includes(k);

export const CACHE_TTL_MS = 30_000;

/** Who is asking. Null/undefined: logged out. */
export type Viewer = { id: string; role: Role | string } | null | undefined;

type FlagState = { enabled: boolean; testers: Set<string> };
type Snapshot = { flags: Map<string, FlagState>; superAdmins: Set<string>; loadedAt: number };

let snapshot: Snapshot | null = null;
let loading: Promise<Snapshot> | null = null;
/** Bumped on every invalidate, so a load that started before a write can't refill the cache with old data. */
let generation = 0;

export function invalidateFeatureCache() {
    snapshot = null;
    loading = null;
    generation++;
}

async function load(db: PrismaClient): Promise<Snapshot> {
    const [flags, admins] = await Promise.all([
        db.featureFlag.findMany({ select: { key: true, enabled: true, testers: { select: { userId: true } } } }),
        db.user.findMany({ where: { role: 'SUPER_ADMIN', status: 'ACTIVE', deletedAt: null }, select: { id: true } }),
    ]);
    return {
        flags: new Map(flags.map((f) => [f.key, { enabled: f.enabled, testers: new Set(f.testers.map((t) => t.userId)) }])),
        superAdmins: new Set(admins.map((a) => a.id)),
        loadedAt: Date.now(),
    };
}

async function getSnapshot(db: PrismaClient = prisma): Promise<Snapshot | null> {
    if (snapshot && Date.now() - snapshot.loadedAt < CACHE_TTL_MS) return snapshot;
    if (!loading) {
        const gen = generation;
        const p = load(db);
        loading = p;
        p.then((s) => { if (gen === generation) snapshot = s; }, () => undefined)
            .finally(() => { if (loading === p) loading = null; });
    }
    try {
        return await loading;
    } catch (err) {
        logger.error({ error: err }, 'feature_flags_load_failed');
        return snapshot; // the last good copy, even if stale; null means every flag is off
    }
}

function stateOf(s: Snapshot | null, key: FeatureKey): FlagState {
    return s?.flags.get(key) ?? { enabled: false, testers: new Set() };
}

/** The rule: enabled for everyone, OR the viewer is a super admin, OR the viewer is a tester. */
export async function isFeatureOn(key: FeatureKey, viewer?: Viewer, db?: PrismaClient): Promise<boolean> {
    if (viewer?.role === 'SUPER_ADMIN') return true;
    const st = stateOf(await getSnapshot(db), key);
    return st.enabled || (!!viewer && st.testers.has(viewer.id));
}

/** Every flag resolved for one viewer: what GET /api/features returns. */
export async function resolveFeatures(viewer?: Viewer, db?: PrismaClient): Promise<Record<FeatureKey, boolean>> {
    const s = await getSnapshot(db);
    const out = {} as Record<FeatureKey, boolean>;
    for (const key of FEATURE_KEYS) {
        const st = stateOf(s, key);
        out[key] = viewer?.role === 'SUPER_ADMIN' || st.enabled || (!!viewer && st.testers.has(viewer.id));
    }
    return out;
}

/**
 * Who a background job may act for. `all`: the flag is on. Otherwise only the listed accounts
 * (testers plus active super admins); an empty list means the job does nothing this tick.
 */
export type FeatureAudience = { all: true } | { all: false; userIds: string[] };

export async function featureAudience(key: FeatureKey, db?: PrismaClient, opts: { superAdmins?: boolean } = {}): Promise<FeatureAudience> {
    const s = await getSnapshot(db);
    const st = stateOf(s, key);
    if (st.enabled) return { all: true };
    const admins = opts.superAdmins === false ? [] : [...(s?.superAdmins ?? [])];
    return { all: false, userIds: [...new Set([...st.testers, ...admins])] };
}

/**
 * The consultations a consult job may touch while the flag is off: both the booker and the doctor
 * must be in the audience, so a test booking never messages a real doctor and a real booking
 * (there should be none while the routes 404) is left alone. Undefined: no limit.
 */
export function consultationScope(a: FeatureAudience): Prisma.ConsultationWhereInput | undefined {
    if (a.all) return undefined;
    return { userId: { in: a.userIds }, doctor: { userId: { in: a.userIds } } };
}

/** May a consult message go to this account now? Flag on: anyone. Off: testers and super admins only. */
export async function consultMayMessage(userId: string, db?: PrismaClient): Promise<boolean> {
    const a = await featureAudience('consult', db);
    return a.all || a.userIds.includes(userId);
}

/** True when a job has nobody to act for this tick (no testers and, where they count, no super admins). */
export const audienceEmpty = (a: FeatureAudience) => !a.all && a.userIds.length === 0;

/**
 * Who a consult message (WhatsApp, push, reminder) may go to while the consult flag is off: only
 * consultations whose booker and doctor are both in the audience, and only recipients who are
 * themselves in it (by account for pushes, by phone for WhatsApp, so a family member's number
 * typed in by a tester is not messaged unless that number is a tester's).
 */
export type MessageScope = { where: Prisma.ConsultationWhereInput; userIds: Set<string>; mobiles: Set<string> };

/** `skip`: flag off and nobody to message. `scope` undefined: flag on, no limit. */
export async function consultMessageScope(db: PrismaClient = prisma): Promise<{ skip: true } | { skip: false; scope?: MessageScope }> {
    const a = await featureAudience('consult', db);
    if (a.all) return { skip: false };
    if (!a.userIds.length) return { skip: true };
    const users = await db.user.findMany({ where: { id: { in: a.userIds } }, select: { mobile: true } });
    return { skip: false, scope: { where: consultationScope(a)!, userIds: new Set(a.userIds), mobiles: new Set(users.map((u) => u.mobile)) } };
}

// ── Admin (super admins only, via routes/features.ts) ─────────────────────────

export class FeatureFlagError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

export type FlagView = {
    key: FeatureKey;
    enabled: boolean;
    description: string | null;
    updatedAt: string | null;
    updatedBy: { id: string; name: string | null } | null;
    testers: { userId: string; name: string | null; mobile: string; role: string; addedAt: string }[];
};

export async function listFlags(db: PrismaClient = prisma): Promise<FlagView[]> {
    const rows = await db.featureFlag.findMany({
        include: { testers: { include: { user: { select: { name: true, mobile: true, role: true } } }, orderBy: { createdAt: 'asc' } } },
    });
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const editorIds = rows.map((r) => r.updatedById).filter((id): id is string => !!id);
    const editors = new Map((await db.user.findMany({ where: { id: { in: editorIds } }, select: { id: true, name: true } })).map((u) => [u.id, u]));
    return FEATURE_KEYS.map((key) => {
        const r = byKey.get(key);
        return {
            key,
            enabled: r?.enabled ?? false,
            description: r?.description ?? null,
            updatedAt: r?.updatedAt.toISOString() ?? null,
            updatedBy: r?.updatedById ? editors.get(r.updatedById) ?? { id: r.updatedById, name: null } : null,
            testers: (r?.testers ?? []).map((t) => ({ userId: t.userId, name: t.user.name, mobile: t.user.mobile, role: t.user.role, addedAt: t.createdAt.toISOString() })),
        };
    });
}

export async function setFlagEnabled(key: FeatureKey, enabled: boolean, actorId: string, db: PrismaClient = prisma) {
    const changed = await db.$transaction(async (tx) => {
        // Row lock, so two admins switching at once both get a correct old → new in the history.
        await tx.$executeRaw`INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES (${key}, false, now()) ON CONFLICT ("key") DO NOTHING`;
        const [cur] = await tx.$queryRaw<{ enabled: boolean }[]>`SELECT "enabled" FROM "FeatureFlag" WHERE "key" = ${key} FOR UPDATE`;
        if (cur.enabled === enabled) return false;
        await tx.featureFlag.update({ where: { key }, data: { enabled, updatedById: actorId } });
        await tx.featureFlagAudit.create({
            data: { flagKey: key, action: enabled ? 'ENABLED' : 'DISABLED', actorId, oldValue: { enabled: cur.enabled }, newValue: { enabled } },
        });
        return true;
    });
    invalidateFeatureCache();
    if (changed) logger.info({ key, enabled, actorId }, 'feature_flag_switched');
    return changed;
}

/** Last 10 digits of an Indian number, as accounts store it. */
export function normaliseMobile(input: string): string | null {
    let digits = input.replace(/\D/g, '');
    // 0091…, +91…, 91…, 0…: strip country/trunk prefixes until 10 digits remain.
    while (digits.length > 10 && /^(00|91|0)/.test(digits)) digits = digits.replace(/^(00|91|0)/, '');
    return /^\d{10}$/.test(digits) ? digits : null;
}

export async function addTester(key: FeatureKey, mobileInput: string, actorId: string, db: PrismaClient = prisma) {
    const mobile = normaliseMobile(mobileInput);
    if (!mobile) throw new FeatureFlagError(400, 'Enter a 10-digit mobile number');
    const user = await db.user.findUnique({ where: { mobile }, select: { id: true, name: true, status: true, deletedAt: true } });
    if (!user || user.deletedAt) throw new FeatureFlagError(404, 'No DocNow account uses this number');
    if (user.status !== 'ACTIVE') throw new FeatureFlagError(400, 'This account is blocked');
    await db.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES (${key}, false, now()) ON CONFLICT ("key") DO NOTHING`;
        const existing = await tx.featureFlagTester.findUnique({ where: { flagKey_userId: { flagKey: key, userId: user.id } } });
        if (existing) throw new FeatureFlagError(409, 'Already a tester');
        await tx.featureFlagTester.create({ data: { flagKey: key, userId: user.id, addedById: actorId } });
        await tx.featureFlagAudit.create({ data: { flagKey: key, action: 'TESTER_ADDED', actorId, targetUserId: user.id, newValue: { mobile } } });
    }).catch((e) => {
        // Two admins adding the same number at once: the loser hits the primary key.
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new FeatureFlagError(409, 'Already a tester');
        throw e;
    });
    invalidateFeatureCache();
    return { userId: user.id, name: user.name, mobile };
}

export async function removeTester(key: FeatureKey, userId: string, actorId: string, db: PrismaClient = prisma) {
    await db.$transaction(async (tx) => {
        const gone = await tx.featureFlagTester.deleteMany({ where: { flagKey: key, userId } });
        if (!gone.count) throw new FeatureFlagError(404, 'Not a tester');
        const user = await tx.user.findUnique({ where: { id: userId }, select: { mobile: true } });
        await tx.featureFlagAudit.create({ data: { flagKey: key, action: 'TESTER_REMOVED', actorId, targetUserId: userId, oldValue: { mobile: user?.mobile ?? null } } });
    });
    invalidateFeatureCache();
}

export async function listAudit(limit = 100, db: PrismaClient = prisma) {
    const rows = await db.featureFlagAudit.findMany({ orderBy: { createdAt: 'desc' }, take: Math.min(Math.max(limit, 1), 500) });
    const ids = [...new Set(rows.flatMap((r) => [r.actorId, r.targetUserId]).filter((id): id is string => !!id))];
    const users = new Map((await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, mobile: true } })).map((u) => [u.id, u]));
    return rows.map((r) => ({
        id: r.id,
        flagKey: r.flagKey,
        action: r.action,
        createdAt: r.createdAt.toISOString(),
        actor: { id: r.actorId, name: users.get(r.actorId)?.name ?? null },
        target: r.targetUserId ? { id: r.targetUserId, name: users.get(r.targetUserId)?.name ?? null, mobile: users.get(r.targetUserId)?.mobile ?? null } : null,
        oldValue: r.oldValue,
        newValue: r.newValue,
    }));
}
