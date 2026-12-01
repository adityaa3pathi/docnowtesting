/**
 * Doctor settlement (P13): what DocNow owes each doctor, per IST calendar month.
 *
 * Rules (owner, 2026-12-01, and Aditya for the three marked *):
 * - Three pay models, set per doctor by a super admin (DoctorContract):
 *   COMMISSION: DocNow keeps commissionBps of the doctor's full fee; the doctor gets the rest.
 *   PAYROLL: DocNow keeps every fee; the doctor gets a monthly salary or an hourly rate for time online
 *   (P10 presence), with no minimum hours.
 *   SUBSCRIPTION: the doctor keeps every fee and pays a monthly fee for N consults; extra consults cost
 *   extraConsultPaise each; nothing carries over; the fee comes out of the payout.
 * - Promo discounts are DocNow's: shares are worked on the full fee. The gateway charge (2.2% + 18% GST
 *   of the card part; the wallet part has none) is DocNow's for commission and payroll, the doctor's
 *   for subscription.
 * - A consult earns when the doctor joined and it was not cancelled: completed, or the patient never
 *   came (*). A cancelled consult earns nothing, whatever the reason. A refund DocNow gives after a
 *   consult that took place is DocNow's cost; taking a share back from a doctor is a manual adjustment.
 * - Doctor no-show (never joined): a penalty, ₹200 for the 1st and 2nd in an IST month, ₹350 after,
 *   and from the 6th the doctor is flagged for a super admin to remove. Joining late is not penalised.
 * - A doctor's first contract covers all their unsettled consults (*); a later edit applies from the
 *   next month. A salary or subscription that starts mid-month is prorated by IST days (*), rounded down.
 * - Months close in order and never reopen. Anything that happens after a month closed goes into the
 *   next open month. A negative month pays nothing and carries into the next.
 * - No GST or TDS for now. Rates are settings (SystemConfig `consult_settlement`).
 *
 * Every write for one doctor takes a transaction-scoped advisory lock on that doctor, so a ledger row
 * can never land in a month while that month is being closed.
 */
import { DoctorContract, DoctorLedgerKind, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db';
import { logAlert } from '../../utils/logger';
import { feeFromBps, paidParts } from './consultations.money';
import { sessionEnd, splitByIstDay } from './consultations.presenceHours';
import { DoctorError } from './doctors.status';

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;
/** Writes the audit row in the same transaction as the change, so a change never lands without one. */
export type AuditHook = (tx: Tx) => Promise<unknown>;

// ── IST months ──────────────────────────────────────────

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
/** effectiveFrom of a doctor's first contract: it covers everything not yet settled. */
export const FIRST_CONTRACT_FROM = new Date(0);

/** The instant the IST calendar month holding `d` starts. */
export function monthStart(d: Date): Date {
    const ist = new Date(d.getTime() + IST_MS);
    return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_MS);
}
export function nextMonth(start: Date): Date {
    return monthStart(new Date(start.getTime() + 32 * DAY_MS));
}
/** YYYY-MM of the IST month holding `d`. */
export function monthKey(d: Date): string {
    return new Date(d.getTime() + IST_MS).toISOString().slice(0, 7);
}
export function parseMonth(key: string): Date {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new DoctorError(400, 'Month must be YYYY-MM');
    return new Date(Date.parse(`${key}-01T00:00:00Z`) - IST_MS);
}
const istDayIndex = (d: Date) => Math.floor((d.getTime() + IST_MS) / DAY_MS);

/**
 * Share of the month [start, end) a salary or subscription starting at `startsAt` covers, as IST days
 * counted / days in the month. Starting on or before the 1st: the whole month. Starting after it ends: none.
 */
export function coveredDays(start: Date, end: Date, startsAt: Date): { days: number; of: number } {
    const of = istDayIndex(end) - istDayIndex(start);
    if (startsAt <= start) return { days: of, of };
    if (startsAt >= end) return { days: 0, of };
    return { days: istDayIndex(end) - istDayIndex(startsAt), of };
}

// ── Settings ────────────────────────────────────────────

export const SETTLEMENT_CONFIG_KEY = 'consult_settlement';

const paise = z.number().int().min(0).max(10_000_000);
export const settlementSettingsSchema = z.object({
    gatewayFeeBps: z.number().int().min(0).max(1000).default(220),
    gatewayGstBps: z.number().int().min(0).max(5000).default(1800),
    penaltyFirstPaise: paise.default(20_000),
    penaltyFirstCount: z.number().int().min(0).max(31).default(2),
    penaltyLaterPaise: paise.default(35_000),
    /** Flag the doctor for removal once their no-shows in one IST month pass this. */
    removalAfter: z.number().int().min(1).max(31).default(5),
    /** DocNow's GST number, printed on statements once the owner sends it. No GST is charged now. */
    docnowGstin: z.string().trim().regex(/^[0-9A-Z]{15}$/, 'A GSTIN is 15 letters and digits').nullable().default(null),
});
export type SettlementSettings = z.infer<typeof settlementSettingsSchema>;
export const DEFAULT_SETTLEMENT_SETTINGS: SettlementSettings = settlementSettingsSchema.parse({});

/** The saved settings, or the defaults when none are saved or the saved value is unreadable. */
export async function settlementSettings(db: Pick<Db, 'systemConfig'> = prisma): Promise<SettlementSettings> {
    const row = await db.systemConfig.findUnique({ where: { key: SETTLEMENT_CONFIG_KEY } });
    if (!row) return DEFAULT_SETTLEMENT_SETTINGS;
    try {
        return settlementSettingsSchema.parse(JSON.parse(row.value));
    } catch (error) {
        // The generic config editor can save anything under this key; never settle on a bad value.
        logAlert('consult_settlement_settings_invalid', { error });
        return DEFAULT_SETTLEMENT_SETTINGS;
    }
}

export async function saveSettlementSettings(input: unknown, adminId: string, db: Db = prisma) {
    const parsed = settlementSettingsSchema.safeParse(input);
    if (!parsed.success) throw new DoctorError(400, parsed.error.issues[0]?.message ?? 'Invalid settings');
    const value = JSON.stringify(parsed.data);
    await db.systemConfig.upsert({
        where: { key: SETTLEMENT_CONFIG_KEY },
        update: { value, updatedBy: adminId },
        create: { key: SETTLEMENT_CONFIG_KEY, value, updatedBy: adminId },
    });
    return parsed.data;
}

// ── Money for one consult ───────────────────────────────

/** Gateway charge on a card payment: the fee, then GST on the fee, each rounded half up. */
export function gatewayCharge(cardPaise: number, s: Pick<SettlementSettings, 'gatewayFeeBps' | 'gatewayGstBps'>): number {
    if (cardPaise <= 0) return 0;
    const fee = feeFromBps(cardPaise, s.gatewayFeeBps);
    return fee + feeFromBps(fee, s.gatewayGstBps);
}

type ContractTerms = Pick<DoctorContract, 'model' | 'commissionBps'>;

/** The doctor's part of one consult's full fee under a contract. */
export function doctorShare(feePaise: number, gatewayPaise: number, contract: ContractTerms): number {
    if (contract.model === 'COMMISSION') return feePaise - feeFromBps(feePaise, contract.commissionBps ?? 0);
    if (contract.model === 'PAYROLL') return 0;
    return feePaise - gatewayPaise;
}

/** The doctor's and DocNow's parts of one consult. `docnowPaise` can be negative (a big promo). */
export function consultSplit(
    c: { feePaise: number; discountPaise: number; cardPaise: number },
    contract: ContractTerms,
    s: Pick<SettlementSettings, 'gatewayFeeBps' | 'gatewayGstBps'>,
) {
    const gatewayPaise = gatewayCharge(c.cardPaise, s);
    const doctorPaise = doctorShare(c.feePaise, gatewayPaise, contract);
    const collected = c.feePaise - c.discountPaise;
    return { gatewayPaise, doctorPaise, docnowPaise: collected - gatewayPaise - doctorPaise };
}

/** Penalty for a doctor's `n`th no-show in an IST month, and whether it crosses the removal line. */
export function penaltyFor(n: number, s: Pick<SettlementSettings, 'penaltyFirstPaise' | 'penaltyFirstCount' | 'penaltyLaterPaise' | 'removalAfter'>) {
    return { amountPaise: n <= s.penaltyFirstCount ? s.penaltyFirstPaise : s.penaltyLaterPaise, removalFlag: n > s.removalAfter };
}

// ── Contracts ───────────────────────────────────────────

const rupeesPaise = z.number().int().min(0).max(100_000_000);
// Strict: a field from another model is an error, not silently dropped.
export const contractInputSchema = z.union([
    z.strictObject({ model: z.literal('COMMISSION'), commissionBps: z.number().int().min(0).max(10_000) }),
    z.strictObject({ model: z.literal('PAYROLL'), payrollBasis: z.literal('MONTHLY'), monthlySalaryPaise: rupeesPaise }),
    z.strictObject({ model: z.literal('PAYROLL'), payrollBasis: z.literal('HOURLY'), hourlyRatePaise: rupeesPaise }),
    z.strictObject({
        model: z.literal('SUBSCRIPTION'),
        subscriptionFeePaise: rupeesPaise,
        includedConsults: z.number().int().min(0).max(10_000),
        extraConsultPaise: rupeesPaise,
    }),
]);
export type ContractInput = z.infer<typeof contractInputSchema>;

async function lockDoctor(tx: Tx, doctorId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doctor-settlement:${doctorId}`}))`;
}

/** The contract in force for a month: the latest version effective on or before its start. */
export function contractForMonth<C extends Pick<DoctorContract, 'effectiveFrom'>>(contracts: C[], periodStart: Date): C | null {
    let best: C | null = null;
    for (const k of contracts) {
        if (k.effectiveFrom <= periodStart && (!best || k.effectiveFrom > best.effectiveFrom)) best = k;
    }
    return best;
}

/**
 * Sets a doctor's contract. The first one applies at once and covers their unsettled consults; any
 * later one applies from the next IST month (editing again before then replaces that pending version).
 */
export async function setContract(doctorId: string, input: unknown, adminId: string, deps: { db?: Db; now?: Date } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const parsed = contractInputSchema.safeParse(input);
    if (!parsed.success) throw new DoctorError(400, parsed.error.issues[0]?.message ?? 'Invalid contract');
    const data = { ...contractData(parsed.data), createdById: adminId };
    return db.$transaction(async (tx) => {
        const doctor = await tx.doctorProfile.findUnique({ where: { id: doctorId }, select: { id: true } });
        if (!doctor) throw new DoctorError(404, 'Doctor not found');
        await lockDoctor(tx, doctorId);
        const any = await tx.doctorContract.findFirst({ where: { doctorId }, select: { id: true } });
        const effectiveFrom = any ? nextMonth(monthStart(now)) : FIRST_CONTRACT_FROM;
        const startsAt = any ? effectiveFrom : now;
        return tx.doctorContract.upsert({
            where: { doctorId_effectiveFrom: { doctorId, effectiveFrom } },
            update: { ...data, startsAt },
            create: { ...data, doctorId, effectiveFrom, startsAt },
        });
    });
}

function contractData(terms: ContractInput) {
    return {
        model: terms.model,
        commissionBps: terms.model === 'COMMISSION' ? terms.commissionBps : null,
        payrollBasis: terms.model === 'PAYROLL' ? terms.payrollBasis : null,
        monthlySalaryPaise: terms.model === 'PAYROLL' && terms.payrollBasis === 'MONTHLY' ? terms.monthlySalaryPaise : null,
        hourlyRatePaise: terms.model === 'PAYROLL' && terms.payrollBasis === 'HOURLY' ? terms.hourlyRatePaise : null,
        subscriptionFeePaise: terms.model === 'SUBSCRIPTION' ? terms.subscriptionFeePaise : null,
        includedConsults: terms.model === 'SUBSCRIPTION' ? terms.includedConsults : null,
        extraConsultPaise: terms.model === 'SUBSCRIPTION' ? terms.extraConsultPaise : null,
    };
}

/**
 * Fixes a mistake in the contract in force (a typo), as if it had been right from the start. Only
 * while none of its months is closed. Earnings already written under it are re-priced with ADJUSTMENT
 * rows for the difference (the ledger is append-only); month-end rows are only written at close, so
 * they use the corrected terms anyway. A real change of terms is setContract: from the next month.
 */
export async function correctContract(doctorId: string, input: unknown, adminId: string, deps: { db?: Db; now?: Date } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const parsed = contractInputSchema.safeParse(input);
    if (!parsed.success) throw new DoctorError(400, parsed.error.issues[0]?.message ?? 'Invalid contract');
    const data = contractData(parsed.data);
    return db.$transaction(async (tx) => {
        await lockDoctor(tx, doctorId);
        const current = contractForMonth(await tx.doctorContract.findMany({ where: { doctorId } }), monthStart(now));
        if (!current) throw new DoctorError(409, 'This doctor has no contract in force yet');
        const closed = await tx.doctorSettlement.findFirst({ where: { doctorId, periodEnd: { gt: current.effectiveFrom } }, select: { periodStart: true } });
        if (closed) throw new DoctorError(409, `${monthKey(closed.periodStart)} is already closed under this contract: change the terms from next month instead`);
        const before = contractView(current);
        const updated = await tx.doctorContract.update({ where: { id: current.id }, data: { ...data, createdById: adminId } });
        const earned = await tx.doctorLedgerEntry.findMany({ where: { doctorId, kind: 'CONSULT_EARNING', contractId: current.id } });
        let repriced = 0;
        for (const e of earned) {
            const prior = await tx.doctorLedgerEntry.aggregate({ where: { kind: 'ADJUSTMENT', key: { startsWith: `reprice:${e.id}:` } }, _sum: { amountPaise: true } });
            const have = e.amountPaise + (prior._sum.amountPaise ?? 0);
            const target = doctorShare(e.feePaise ?? 0, e.gatewayPaise ?? 0, updated);
            if (target === have) continue;
            await tx.doctorLedgerEntry.create({
                data: {
                    key: `reprice:${e.id}:${updated.updatedAt.getTime()}`, doctorId, kind: 'ADJUSTMENT', periodStart: e.periodStart, eventAt: e.eventAt,
                    amountPaise: target - have, consultationId: e.consultationId, contractId: current.id, note: 'Contract corrected', createdById: adminId,
                },
            });
            repriced++;
        }
        return { contract: updated, before, repriced };
    });
}

export async function listContracts(doctorId: string, db: Db = prisma) {
    return db.doctorContract.findMany({ where: { doctorId }, orderBy: { effectiveFrom: 'asc' } });
}

// ── Ledger writes ───────────────────────────────────────

/** The month a row for an event at `eventAt` belongs to: its own, or the first one not yet closed. */
async function openMonthFor(tx: Tx, doctorId: string, eventAt: Date): Promise<Date> {
    const last = await tx.doctorSettlement.findFirst({ where: { doctorId }, orderBy: { periodStart: 'desc' }, select: { periodStart: true } });
    const own = monthStart(eventAt);
    return last && own <= last.periodStart ? nextMonth(last.periodStart) : own;
}

const isUniqueClash = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Earning rows not yet written: the doctor joined, it was not cancelled, the doctor was not marked absent. */
async function earningCandidates(db: Db, doctorId: string | undefined, limit: number) {
    const doctorFilter = doctorId ? Prisma.sql`AND c."doctorId" = ${doctorId}` : Prisma.empty;
    return db.$queryRaw<{ id: string }[]>`
        SELECT c.id FROM "Consultation" c
        WHERE c."doctorJoinedAt" IS NOT NULL AND c."cancelledAt" IS NULL
          AND c.status::text IN ('COMPLETED', 'NO_SHOW_PATIENT', 'REFUNDED')
          ${doctorFilter}
          AND EXISTS (SELECT 1 FROM "DoctorContract" k WHERE k."doctorId" = c."doctorId")
          AND NOT EXISTS (SELECT 1 FROM "ConsultationRefund" r WHERE r."consultationId" = c.id AND r.reason = 'DOCTOR_NO_SHOW')
          AND NOT EXISTS (SELECT 1 FROM "DoctorLedgerEntry" e WHERE e.key = 'earn:' || c.id)
        ORDER BY COALESCE(c."endedAt", c."startsAt"), c.id
        LIMIT ${limit}`;
}

/**
 * Penalty rows not yet written: the doctor never joined and the booking was settled as their no-show.
 * Like earnings, only once the doctor has a contract (the first one covers their earlier no-shows).
 */
async function penaltyCandidates(db: Db, doctorId: string | undefined, limit: number) {
    const doctorFilter = doctorId ? Prisma.sql`AND c."doctorId" = ${doctorId}` : Prisma.empty;
    return db.$queryRaw<{ id: string }[]>`
        SELECT c.id FROM "Consultation" c
        WHERE c."doctorJoinedAt" IS NULL
          AND (c.status::text = 'NO_SHOW_DOCTOR'
               OR EXISTS (SELECT 1 FROM "ConsultationRefund" r WHERE r."consultationId" = c.id AND r.reason = 'DOCTOR_NO_SHOW'))
          ${doctorFilter}
          AND EXISTS (SELECT 1 FROM "DoctorContract" k WHERE k."doctorId" = c."doctorId")
          AND NOT EXISTS (SELECT 1 FROM "DoctorLedgerEntry" e WHERE e.key = 'penalty:' || c.id)
        ORDER BY c."startsAt", c.id
        LIMIT ${limit}`;
}

async function writeEarning(db: Db, consultationId: string, s: SettlementSettings): Promise<boolean> {
    try {
        return await db.$transaction(async (tx) => {
            const c = await tx.consultation.findUniqueOrThrow({
                where: { id: consultationId },
                select: {
                    id: true, doctorId: true, feePaise: true, discountPaise: true, startsAt: true, endedAt: true, confirmingPaymentId: true,
                    payments: { select: { id: true, source: true, status: true, razorpayPaymentId: true, amountPaise: true } },
                },
            });
            await lockDoctor(tx, c.doctorId);
            const key = `earn:${c.id}`;
            if (await tx.doctorLedgerEntry.findUnique({ where: { key }, select: { id: true } })) return false;
            const eventAt = c.endedAt ?? c.startsAt;
            const contracts = await tx.doctorContract.findMany({ where: { doctorId: c.doctorId } });
            // Terms of the month the consult happened in, even when its row lands in a later month.
            const contract = contractForMonth(contracts, monthStart(eventAt));
            if (!contract) return false;
            const cardPaise = paidParts(c).filter((p) => p.source === 'RAZORPAY').reduce((sum, p) => sum + p.amountPaise, 0);
            const split = consultSplit({ feePaise: c.feePaise, discountPaise: c.discountPaise, cardPaise }, contract, s);
            await tx.doctorLedgerEntry.create({
                data: {
                    key, doctorId: c.doctorId, kind: 'CONSULT_EARNING', eventAt,
                    periodStart: await openMonthFor(tx, c.doctorId, eventAt),
                    amountPaise: split.doctorPaise, consultationId: c.id, contractId: contract.id,
                    feePaise: c.feePaise, discountPaise: c.discountPaise, cardPaise, gatewayPaise: split.gatewayPaise, docnowPaise: split.docnowPaise,
                },
            });
            return true;
        });
    } catch (e) {
        if (isUniqueClash(e)) return false;
        throw e;
    }
}

async function writePenalty(db: Db, consultationId: string, s: SettlementSettings): Promise<boolean> {
    try {
        return await db.$transaction(async (tx) => {
            const c = await tx.consultation.findUniqueOrThrow({ where: { id: consultationId }, select: { id: true, doctorId: true, startsAt: true } });
            await lockDoctor(tx, c.doctorId);
            const key = `penalty:${c.id}`;
            if (await tx.doctorLedgerEntry.findUnique({ where: { key }, select: { id: true } })) return false;
            const month = monthStart(c.startsAt);
            const before = await tx.doctorLedgerEntry.count({
                where: { doctorId: c.doctorId, kind: 'NO_SHOW_PENALTY', eventAt: { gte: month, lt: nextMonth(month) } },
            });
            const n = before + 1;
            const p = penaltyFor(n, s);
            await tx.doctorLedgerEntry.create({
                data: {
                    key, doctorId: c.doctorId, kind: 'NO_SHOW_PENALTY', eventAt: c.startsAt,
                    periodStart: await openMonthFor(tx, c.doctorId, c.startsAt),
                    amountPaise: -p.amountPaise, consultationId: c.id, penaltyNumber: n, removalFlag: p.removalFlag,
                },
            });
            if (p.removalFlag) logAlert('consult_doctor_removal_flag', { doctorId: c.doctorId, month: monthKey(c.startsAt), noShows: n });
            return true;
        });
    } catch (e) {
        if (isUniqueClash(e)) return false;
        throw e;
    }
}

const SYNC_BATCH = 200;
/** A guard, not a limit anyone should reach: 200 x 500 rows in one run. */
const MAX_SYNC_ROUNDS = 500;

/**
 * Writes the ledger rows for consults that have finished since the last run: earnings and no-show
 * penalties. Safe to run any number of times at once: each row has its own key.
 */
export async function syncDoctorLedger(deps: { db?: Db; doctorId?: string } = {}) {
    const db = deps.db ?? prisma;
    const s = await settlementSettings(db);
    let earnings = 0;
    let penalties = 0;
    let rounds = 0;
    // Batches until nothing is left, so closing a month never misses a row it should hold.
    for (;;) {
        const rows = await earningCandidates(db, deps.doctorId, SYNC_BATCH);
        let wrote = 0;
        for (const r of rows) if (await writeEarning(db, r.id, s)) wrote++;
        earnings += wrote;
        // A full batch can be all rows another sync just wrote; ask again rather than stop early.
        if (rows.length < SYNC_BATCH || ++rounds > MAX_SYNC_ROUNDS) break;
    }
    rounds = 0;
    for (;;) {
        const rows = await penaltyCandidates(db, deps.doctorId, SYNC_BATCH);
        let wrote = 0;
        for (const r of rows) if (await writePenalty(db, r.id, s)) wrote++;
        penalties += wrote;
        if (rows.length < SYNC_BATCH || ++rounds > MAX_SYNC_ROUNDS) break;
    }
    return { earnings, penalties };
}

export const adjustmentSchema = z.object({
    /** Positive: DocNow owes the doctor more. Negative: taken back. */
    amountPaise: z.number().int().refine((v) => v !== 0, 'Enter an amount').refine((v) => Math.abs(v) <= 100_000_000, 'Amount too large'),
    reason: z.string().trim().min(3, 'Give a reason').max(300),
    consultationId: z.string().uuid().optional(),
    /** The page's id for this request, so a double click writes one row. */
    requestId: z.string().uuid(),
});

/** `created` is false when this requestId was already used: the same row comes back and nothing is written. */
export async function addAdjustment(doctorId: string, input: unknown, adminId: string, deps: { db?: Db; now?: Date; audit?: (tx: Tx, entry: { id: string; amountPaise: number; note: string | null }) => Promise<unknown> } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const parsed = adjustmentSchema.safeParse(input);
    if (!parsed.success) throw new DoctorError(400, parsed.error.issues[0]?.message ?? 'Invalid adjustment');
    const a = parsed.data;
    const key = `adj:${a.requestId}`;
    try {
        return await db.$transaction(async (tx) => {
            const doctor = await tx.doctorProfile.findUnique({ where: { id: doctorId }, select: { id: true } });
            if (!doctor) throw new DoctorError(404, 'Doctor not found');
            await lockDoctor(tx, doctorId);
            const existing = await tx.doctorLedgerEntry.findUnique({ where: { key } });
            if (existing) {
                if (existing.doctorId !== doctorId || existing.amountPaise !== a.amountPaise) throw new DoctorError(409, 'This request was already used for a different adjustment');
                return { entry: existing, created: false };
            }
            if (a.consultationId) {
                const c = await tx.consultation.findUnique({ where: { id: a.consultationId }, select: { doctorId: true } });
                if (!c || c.doctorId !== doctorId) throw new DoctorError(400, 'That consultation is not this doctor\'s');
            }
            const entry = await tx.doctorLedgerEntry.create({
                data: {
                    key, doctorId, kind: 'ADJUSTMENT', eventAt: now, periodStart: await openMonthFor(tx, doctorId, now),
                    amountPaise: a.amountPaise, consultationId: a.consultationId ?? null, note: a.reason, createdById: adminId,
                },
            });
            await deps.audit?.(tx, entry);
            return { entry, created: true };
        });
    } catch (e) {
        if (!isUniqueClash(e)) throw e;
        const existing = await db.doctorLedgerEntry.findUniqueOrThrow({ where: { key } });
        if (existing.doctorId !== doctorId || existing.amountPaise !== a.amountPaise) throw new DoctorError(409, 'This request was already used for a different adjustment');
        return { entry: existing, created: false };
    }
}

// ── Month statements ────────────────────────────────────

/** Seconds a doctor was online inside [from, to), from P10's presence sessions (same end rule as presenceHours). */
async function onlineSeconds(tx: Tx, doctorId: string, from: Date, to: Date, now: Date): Promise<number> {
    const until = new Date(Math.min(to.getTime(), now.getTime()));
    if (until <= from) return 0;
    const rows = await tx.doctorPresence.findMany({
        where: { doctorId, startedAt: { lt: until }, OR: [{ endedAt: null }, { endedAt: { gt: from } }] },
        select: { startedAt: true, lastSeenAt: true, endedAt: true },
    });
    let seconds = 0;
    for (const r of rows) for (const s of splitByIstDay(r.startedAt, sessionEnd(r, now), from, until).values()) seconds += s;
    return Math.floor(seconds);
}

type PlannedRow = { key: string; kind: DoctorLedgerKind; amountPaise: number; quantity: number | null; note: string };

/** The month-end rows (salary or hours, subscription fee and extras) for a month, not yet written. */
async function monthEndRows(tx: Tx, doctorId: string, periodStart: Date, contract: DoctorContract, now: Date): Promise<PlannedRow[]> {
    const periodEnd = nextMonth(periodStart);
    const tag = `${doctorId}:${monthKey(periodStart)}`;
    const cover = coveredDays(periodStart, periodEnd, contract.startsAt);
    const prorated = cover.days < cover.of ? ` (${cover.days} of ${cover.of} days)` : '';
    if (contract.model === 'PAYROLL') {
        if (contract.payrollBasis === 'MONTHLY') {
            if (cover.days === 0) return [];
            const amount = Math.floor(((contract.monthlySalaryPaise ?? 0) * cover.days) / cover.of);
            return [{ key: `payroll:${tag}`, kind: 'PAYROLL', amountPaise: amount, quantity: cover.days, note: `Monthly salary${prorated}` }];
        }
        const from = new Date(Math.max(periodStart.getTime(), contract.startsAt.getTime()));
        const seconds = await onlineSeconds(tx, doctorId, from, periodEnd, now);
        const amount = Math.round(((contract.hourlyRatePaise ?? 0) * seconds) / 3600);
        return [{ key: `payroll:${tag}`, kind: 'PAYROLL', amountPaise: amount, quantity: seconds, note: 'Hours online' }];
    }
    if (contract.model === 'SUBSCRIPTION') {
        const fee = Math.floor(((contract.subscriptionFeePaise ?? 0) * cover.days) / cover.of);
        const { used, included } = await subscriptionUsage(tx, doctorId, periodStart, contract);
        const extra = Math.max(0, used - included);
        const rows: PlannedRow[] = [];
        if (fee > 0) rows.push({ key: `subfee:${tag}`, kind: 'SUBSCRIPTION_FEE', amountPaise: -fee, quantity: included, note: `Subscription, ${included} consults${prorated}` });
        if (extra > 0) rows.push({ key: `subextra:${tag}`, kind: 'SUBSCRIPTION_EXTRA', amountPaise: -extra * (contract.extraConsultPaise ?? 0), quantity: extra, note: `${extra} consults beyond the plan (${used} used of ${included})` });
        return rows;
    }
    return [];
}

/**
 * A subscription month's consults counted against the plan, and the plan's included consults
 * (prorated like the fee). The month-end rows charge extras from this; screens show "used X of Y".
 */
async function subscriptionUsage(
    tx: Tx, doctorId: string, periodStart: Date,
    contract: Pick<DoctorContract, 'startsAt' | 'includedConsults'>,
): Promise<{ used: number; included: number }> {
    const cover = coveredDays(periodStart, nextMonth(periodStart), contract.startsAt);
    const included = Math.floor(((contract.includedConsults ?? 0) * cover.days) / cover.of);
    if (cover.days === 0) return { used: 0, included };
    const subContracts = await tx.doctorContract.findMany({ where: { doctorId, model: 'SUBSCRIPTION' }, select: { id: true } });
    // Only consults since the subscription started count against it. Earlier ones the first
    // contract covers are the doctor's, with no fee and no extras: they never agreed a plan then.
    const used = await tx.doctorLedgerEntry.count({
        where: { doctorId, periodStart, kind: 'CONSULT_EARNING', contractId: { in: subContracts.map((k) => k.id) }, eventAt: { gte: contract.startsAt } },
    });
    return { used, included };
}

type EntryRow = { kind: DoctorLedgerKind; amountPaise: number };

export function totalsFor(entries: EntryRow[], carryInPaise: number) {
    const sum = (kinds: DoctorLedgerKind[]) => entries.filter((e) => kinds.includes(e.kind)).reduce((s, e) => s + e.amountPaise, 0);
    const earningsPaise = sum(['CONSULT_EARNING']);
    const penaltiesPaise = sum(['NO_SHOW_PENALTY']);
    const payrollPaise = sum(['PAYROLL']);
    const subscriptionPaise = sum(['SUBSCRIPTION_FEE', 'SUBSCRIPTION_EXTRA']);
    const adjustmentsPaise = sum(['ADJUSTMENT']);
    const totalPaise = earningsPaise + penaltiesPaise + payrollPaise + subscriptionPaise + adjustmentsPaise + carryInPaise;
    return {
        consultCount: entries.filter((e) => e.kind === 'CONSULT_EARNING').length,
        earningsPaise, penaltiesPaise, payrollPaise, subscriptionPaise, adjustmentsPaise, carryInPaise,
        totalPaise,
        payablePaise: Math.max(0, totalPaise),
        carryOutPaise: Math.min(0, totalPaise),
    };
}

/** The first month a doctor can close: after their last closed one, or their first month with anything in it. */
async function firstOpenMonth(tx: Tx, doctorId: string): Promise<Date | null> {
    const last = await tx.doctorSettlement.findFirst({ where: { doctorId }, orderBy: { periodStart: 'desc' }, select: { periodStart: true } });
    if (last) return nextMonth(last.periodStart);
    const [entry, contract] = await Promise.all([
        tx.doctorLedgerEntry.findFirst({ where: { doctorId }, orderBy: { periodStart: 'asc' }, select: { periodStart: true } }),
        tx.doctorContract.findFirst({ where: { doctorId }, orderBy: { startsAt: 'asc' }, select: { startsAt: true } }),
    ]);
    const candidates = [entry?.periodStart, contract ? monthStart(contract.startsAt) : undefined].filter((d): d is Date => !!d);
    if (candidates.length === 0) return null;
    return new Date(Math.min(...candidates.map((d) => d.getTime())));
}

const contractView = (k: DoctorContract) => ({
    id: k.id, model: k.model, effectiveFrom: k.effectiveFrom, startsAt: k.startsAt, commissionBps: k.commissionBps,
    payrollBasis: k.payrollBasis, monthlySalaryPaise: k.monthlySalaryPaise, hourlyRatePaise: k.hourlyRatePaise,
    subscriptionFeePaise: k.subscriptionFeePaise, includedConsults: k.includedConsults, extraConsultPaise: k.extraConsultPaise,
});

/**
 * Each row with the pay model it was priced under (its own contract), so a row that landed in a later
 * month, or a month after a change of terms, is still explained by the right terms.
 */
function withModels<E extends { contractId: string | null }>(entries: E[], contracts: Pick<DoctorContract, 'id' | 'model'>[]) {
    const models = new Map(contracts.map((k) => [k.id, k.model]));
    return entries.map((e) => ({ ...e, model: e.contractId ? models.get(e.contractId) ?? null : null }));
}

/**
 * A month's statement for one doctor. A closed month comes from its settlement row; an open one is
 * worked out now, including the month-end rows it would get if it closed with what is known so far.
 */
export async function monthStatement(doctorId: string, month: string, deps: { db?: Db; now?: Date } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const periodStart = parseMonth(month);
    const periodEnd = nextMonth(periodStart);
    const doctor = await db.doctorProfile.findUnique({ where: { id: doctorId }, select: { id: true, displayName: true } });
    if (!doctor) throw new DoctorError(404, 'Doctor not found');
    const entries = await db.doctorLedgerEntry.findMany({ where: { doctorId, periodStart }, orderBy: [{ eventAt: 'asc' }, { createdAt: 'asc' }] });
    const settlement = await db.doctorSettlement.findUnique({ where: { doctorId_periodStart: { doctorId, periodStart } } });
    if (settlement) {
        // The terms the month closed under (startsAt is a string in the JSON snapshot).
        const snap = settlement.contractSnapshot as { model?: string; startsAt?: string; includedConsults?: number | null } | null;
        const usage = snap?.model === 'SUBSCRIPTION' && snap.startsAt
            ? await subscriptionUsage(db, doctorId, periodStart, { startsAt: new Date(snap.startsAt), includedConsults: snap.includedConsults ?? null })
            : null;
        const contracts = await db.doctorContract.findMany({ where: { doctorId } });
        return {
            doctor, month, periodStart, periodEnd, status: settlement.status, closable: false, earlierMonthOpen: false, firstOpenMonth: null as string | null, beforeStart: false,
            settlement, contract: settlement.contractSnapshot, totals: null, entries: withModels(entries, contracts), planned: [] as PlannedRow[], usage,
        };
    }

    return db.$transaction(async (tx) => {
        const contracts = await tx.doctorContract.findMany({ where: { doctorId } });
        const contract = contractForMonth(contracts, periodStart);
        const planned = contract ? await monthEndRows(tx, doctorId, periodStart, contract, now) : [];
        const prev = await tx.doctorSettlement.findFirst({ where: { doctorId, periodStart: { lt: periodStart } }, orderBy: { periodStart: 'desc' } });
        // The carry belongs to the month right after the last closed one. Later open months show none
        // yet (the month before them may still change it), so a debt is never shown twice.
        const carriesIn = !!prev && nextMonth(prev.periodStart).getTime() === periodStart.getTime();
        const totals = totalsFor([...entries, ...planned], carriesIn ? prev.carryOutPaise : 0);
        const usage = contract?.model === 'SUBSCRIPTION' ? await subscriptionUsage(tx, doctorId, periodStart, contract) : null;
        // The month closeMonth would take next: an earlier one means this one cannot close yet; a later
        // one means this month is before the doctor's payouts start (nothing to settle, never closed).
        const first = await firstOpenMonth(tx, doctorId);
        const earlierMonthOpen = !!first && first < periodStart;
        const beforeStart = !first || first > periodStart;
        return {
            earlierMonthOpen,
            firstOpenMonth: first && first.getTime() !== periodStart.getTime() ? monthKey(first) : null,
            beforeStart,
            doctor, month, periodStart, periodEnd,
            status: 'OPEN' as const,
            closable: now >= periodEnd && !!contract && !!first && first.getTime() === periodStart.getTime(),
            settlement: null,
            contract: contract ? contractView(contract) : null,
            totals, entries: withModels(entries, contracts), planned, usage,
        };
    });
}

/**
 * Closes a doctor's month: writes its month-end rows, snapshots the totals and locks it. Months close
 * in order, only once they are over, and only with a contract in force.
 */
export async function closeMonth(doctorId: string, month: string, adminId: string, deps: { db?: Db; now?: Date; audit?: (tx: Tx, s: { id: string; payablePaise: number; carryOutPaise: number }) => Promise<unknown> } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const periodStart = parseMonth(month);
    const periodEnd = nextMonth(periodStart);
    if (now < periodEnd) throw new DoctorError(409, 'This month is not over yet');
    // Rows for everything that finished before now, so the month holds what it should.
    await syncDoctorLedger({ db, doctorId });
    return db.$transaction(async (tx) => {
        const doctor = await tx.doctorProfile.findUnique({ where: { id: doctorId }, select: { id: true } });
        if (!doctor) throw new DoctorError(404, 'Doctor not found');
        await lockDoctor(tx, doctorId);
        const existing = await tx.doctorSettlement.findUnique({ where: { doctorId_periodStart: { doctorId, periodStart } } });
        if (existing) return { settlement: existing, created: false };
        const first = await firstOpenMonth(tx, doctorId);
        if (!first) throw new DoctorError(409, 'Nothing to settle for this doctor yet');
        if (periodStart.getTime() !== first.getTime()) throw new DoctorError(409, `Close ${monthKey(first)} first: months close in order`);
        const contract = contractForMonth(await tx.doctorContract.findMany({ where: { doctorId } }), periodStart);
        if (!contract) throw new DoctorError(409, 'Set this doctor\'s contract before closing the month');

        for (const r of await monthEndRows(tx, doctorId, periodStart, contract, now)) {
            await tx.doctorLedgerEntry.create({
                data: { key: r.key, doctorId, kind: r.kind, periodStart, eventAt: periodStart, amountPaise: r.amountPaise, quantity: r.quantity, note: r.note, contractId: contract.id },
            });
        }
        const entries = await tx.doctorLedgerEntry.findMany({ where: { doctorId, periodStart }, select: { kind: true, amountPaise: true } });
        const prev = await tx.doctorSettlement.findFirst({ where: { doctorId, periodStart: { lt: periodStart } }, orderBy: { periodStart: 'desc' } });
        const totals = totalsFor(entries, prev?.carryOutPaise ?? 0);
        const nothingDue = totals.payablePaise === 0;
        const settlement = await tx.doctorSettlement.create({
            data: {
                doctorId, periodStart, periodEnd, contractSnapshot: contractView(contract) as unknown as Prisma.InputJsonValue,
                ...totals, closedById: adminId, closedAt: now,
                // Nothing to transfer: done at close, so the "awaiting transfer" list only holds real payments.
                ...(nothingDue ? { status: 'PAID' as const, paidAt: now, paidReference: 'NOTHING_DUE', paidById: adminId, paidMarkedAt: now } : {}),
            },
        });
        await deps.audit?.(tx, settlement);
        return { settlement, created: true };
    });
}

export const markPaidSchema = z.object({
    reference: z.string().trim().min(3, 'Enter the bank transfer reference').max(100),
    paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
});

/** Records the bank transfer for a closed month. Repeating it with the same reference changes nothing. */
export async function markMonthPaid(
    doctorId: string, month: string, input: unknown, adminId: string,
    deps: { db?: Db; now?: Date; audit?: (tx: Tx, s: { id: string; paidReference: string | null; paidAt: Date | null }) => Promise<unknown> } = {},
) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const periodStart = parseMonth(month);
    const parsed = markPaidSchema.safeParse(input);
    if (!parsed.success) throw new DoctorError(400, parsed.error.issues[0]?.message ?? 'Invalid payment details');
    const paidAt = new Date(Date.parse(`${parsed.data.paidOn}T00:00:00Z`) - IST_MS);
    if (Number.isNaN(paidAt.getTime()) || new Date(paidAt.getTime() + IST_MS).toISOString().slice(0, 10) !== parsed.data.paidOn) throw new DoctorError(400, 'Enter a real date');
    if (paidAt.getTime() > now.getTime()) throw new DoctorError(400, 'The payment date cannot be in the future');
    return db.$transaction(async (tx) => {
        const s = await tx.doctorSettlement.findUnique({ where: { doctorId_periodStart: { doctorId, periodStart } } });
        if (!s) throw new DoctorError(409, 'Close the month before marking it paid');
        if (paidAt < s.periodEnd) throw new DoctorError(400, 'The payment date is before the month ended');
        if (s.status === 'PAID') {
            // A repeat with the same reference (a lost reply, a double click) changes nothing and is not audited again.
            if (s.paidReference === parsed.data.reference) return s;
            throw new DoctorError(409, 'This month is already marked paid');
        }
        const res = await tx.doctorSettlement.updateMany({
            where: { id: s.id, status: 'CLOSED' },
            data: { status: 'PAID', paidAt, paidReference: parsed.data.reference, paidById: adminId, paidMarkedAt: now },
        });
        const after = await tx.doctorSettlement.findUniqueOrThrow({ where: { id: s.id } });
        if (res.count === 0) {
            if (after.paidReference !== parsed.data.reference) throw new DoctorError(409, 'This month is already marked paid');
            return after;
        }
        await deps.audit?.(tx, after);
        return after;
    });
}

/** One row per doctor for a month: open or closed, payable, flags. For the super admin's list. */
export async function monthOverview(month: string, deps: { db?: Db; now?: Date } = {}) {
    const db = deps.db ?? prisma;
    const now = deps.now ?? new Date();
    const periodStart = parseMonth(month);
    const doctors = await db.doctorProfile.findMany({
        where: { OR: [{ contracts: { some: {} } }, { ledgerEntries: { some: { periodStart } } }] },
        select: { id: true, displayName: true, status: true },
        orderBy: { displayName: 'asc' },
    });
    const out = [];
    for (const d of doctors) {
        const st = await monthStatement(d.id, month, { db, now });
        // Before their first month with anything to settle: not part of this month's payouts.
        if (st.beforeStart) continue;
        const totals = st.settlement ?? st.totals!;
        out.push({
            doctorId: d.id,
            doctorName: d.displayName,
            doctorStatus: d.status,
            status: st.status,
            model: (st.contract as { model?: string } | null)?.model ?? null,
            consultCount: totals.consultCount,
            totalPaise: totals.totalPaise,
            payablePaise: totals.payablePaise,
            carryOutPaise: totals.carryOutPaise,
            removalFlag: st.entries.some((e) => e.removalFlag),
            // Penalty rows in this month's statement (a late one from a closed month lands here too).
            penaltyCount: st.entries.filter((e) => e.kind === 'NO_SHOW_PENALTY').length,
            closable: st.closable,
            earlierMonthOpen: st.earlierMonthOpen,
            firstOpenMonth: st.firstOpenMonth,
            paidAt: st.settlement?.paidAt ?? null,
            paidReference: st.settlement?.paidReference ?? null,
        });
    }
    return out;
}

/** What a doctor sees of their own month: no DocNow margin, no admin ids. */
export async function myMonth(doctorId: string, month: string, deps: { db?: Db; now?: Date } = {}) {
    const st = await monthStatement(doctorId, month, deps);
    const entries = st.entries.map((e) => ({
        id: e.id, kind: e.kind, eventAt: e.eventAt, amountPaise: e.amountPaise, consultationId: e.consultationId,
        feePaise: e.feePaise, gatewayPaise: e.gatewayPaise, penaltyNumber: e.penaltyNumber, quantity: e.quantity, note: e.note, model: e.model,
    }));
    const totals = st.settlement
        ? (({ consultCount, earningsPaise, penaltiesPaise, payrollPaise, subscriptionPaise, adjustmentsPaise, carryInPaise, totalPaise, payablePaise, carryOutPaise }) =>
            ({ consultCount, earningsPaise, penaltiesPaise, payrollPaise, subscriptionPaise, adjustmentsPaise, carryInPaise, totalPaise, payablePaise, carryOutPaise }))(st.settlement)
        : st.totals!;
    return {
        month: st.month,
        status: st.status,
        contract: st.contract,
        totals,
        paid: st.settlement?.status === 'PAID' ? { paidAt: st.settlement.paidAt, reference: st.settlement.paidReference } : null,
        entries,
        planned: st.planned.map(({ kind, amountPaise, quantity, note }) => ({ kind, amountPaise, quantity, note })),
        usage: st.usage,
    };
}

