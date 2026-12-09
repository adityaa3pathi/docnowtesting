/**
 * Removes test consultations made on production while consult was dark-launched, so they never reach
 * doctor earnings, payouts, reports or review averages. Run it before launch, and before any month
 * holding test bookings is closed for a doctor.
 *
 * A consultation is a test one when its booker or its doctor is one of the given test accounts.
 * Nothing is touched unless every check passes:
 * - every phone given belongs to an account (a typo must not quietly leave a tester's bookings behind);
 * - the consultation is finished (no live booking, no hold) and no refund is still being processed;
 * - it has no unpaid Razorpay order: once its row is gone a late payment would be captured with no
 *   record. Orders over 48 h old may be let through with --allow-open-orders (listed, to watch for);
 * - its booker is a test account too, unless the doctor is the only test account and you allow real bookers.
 * A consultation with ledger rows in a month that doctor has already closed is left in place and
 * listed (a closed month never changes; correct it with an ADJUSTMENT in Doctor Payouts).
 *
 * What it does NOT do: move money. Card payments captured by Razorpay are listed so they can be
 * refunded from the Razorpay dashboard; wallet history stays. Files uploaded to S3 for these bookings
 * are listed by key; the database rows go. The health-record access log is kept (it is an audit trail).
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { normaliseMobile } from '../services/featureFlags';
import { monthKey } from '../modules/consultations/consultations.settlement';

const FINAL = ['COMPLETED', 'CANCELLED', 'NO_SHOW_PATIENT', 'NO_SHOW_DOCTOR', 'EXPIRED', 'REFUNDED'] as const;
/** An unpaid Razorpay order is re-checked by the reconciler this long (a late payment still confirms it). */
const LATE_PAYMENT_WINDOW_MS = 48 * 3_600_000;

export type CleanupInput = { mobiles?: string[]; consultTesters?: boolean; allowRealBookers?: boolean; allowOpenOrders?: boolean; now?: Date };

export type CleanupPlan = {
    testAccounts: { id: string; mobile: string; name: string | null; role: string }[];
    unknownMobiles: string[];
    consultations: { id: string; status: string; startsAt: string; bookerMobile: string; bookerIsTest: boolean; doctor: string; doctorIsTest: boolean }[];
    counts: Record<string, number>;
    ledger: { doctorId: string; doctor: string; month: string; rows: number; amountPaise: number }[];
    cardPayments: { consultationId: string; razorpayPaymentId: string; amountPaise: number; refundedPaise: number; netPaise: number; bookerIsTest: boolean }[];
    /** Unpaid Razorpay orders removed with --allow-open-orders: a payment on one later is money with no booking. */
    openOrders: { consultationId: string; razorpayOrderId: string; amountPaise: number }[];
    walletPaise: number;
    /** Wallet money real accounts paid for removed bookings (with --allow-real-bookers): refund to their wallet. */
    realWallet: { consultationId: string; bookerMobile: string; amountPaise: number }[];
    /** Left in place: ledger rows in a month that doctor already closed. */
    keptClosedMonth: { consultationId: string; doctor: string; month: string }[];
    files: string[];
    freedSlots: number;
    blockers: string[];
};

const iso = (d: Date) => d.toISOString();

/** Read-only: what would be removed, and anything that stops it. */
export async function planCleanup(db: PrismaClient | Prisma.TransactionClient, input: CleanupInput): Promise<CleanupPlan & { ids: string[]; slotIds: string[]; ledgerIds: string[]; promoCounts: Map<string, number> }> {
    const now = input.now ?? new Date();
    const blockers: string[] = [];

    const wanted = new Set<string>();
    const unknownMobiles: string[] = [];
    for (const raw of input.mobiles ?? []) {
        const m = normaliseMobile(raw);
        if (!m) { blockers.push(`Not a mobile number: "${raw}"`); continue; }
        wanted.add(m);
    }
    const byMobile = wanted.size ? await db.user.findMany({ where: { mobile: { in: [...wanted] } }, select: { id: true, mobile: true, name: true, role: true } }) : [];
    for (const m of wanted) if (!byMobile.some((u) => u.mobile === m)) unknownMobiles.push(m);
    if (unknownMobiles.length) blockers.push(`No account for ${unknownMobiles.join(', ')}: check the numbers`);
    const fromFlag = input.consultTesters
        ? (await db.featureFlagTester.findMany({ where: { flagKey: 'consult' }, select: { user: { select: { id: true, mobile: true, name: true, role: true } } } })).map((t) => t.user)
        : [];
    const accounts = new Map([...byMobile, ...fromFlag].map((u) => [u.id, u]));
    const ids = [...accounts.keys()];
    if (!ids.length) blockers.push('No test accounts given (use --phones and/or --consult-testers)');

    const candidates = ids.length
        ? await db.consultation.findMany({
            where: { OR: [{ userId: { in: ids } }, { doctor: { userId: { in: ids } } }] },
            select: {
                id: true, status: true, startsAt: true, slotId: true, userId: true,
                user: { select: { mobile: true } },
                doctor: { select: { id: true, displayName: true, userId: true } },
                payments: { select: { source: true, status: true, amountPaise: true, razorpayOrderId: true, razorpayPaymentId: true, createdAt: true, refunds: { select: { status: true, amountPaise: true } } } },
                refunds: { select: { status: true } },
                attachments: { select: { storageKey: true } },
                promoRedemption: { select: { promoCodeId: true } },
            },
            orderBy: { startsAt: 'asc' },
        })
        : [];
    const candidateIds = new Set(candidates.map((c) => c.id));

    // Ledger rows of these consultations, plus any left pointing at a consultation that no longer exists.
    const ledgerRows = await db.doctorLedgerEntry.findMany({
        where: { consultationId: { not: null }, OR: [{ consultationId: { in: [...candidateIds] } }, ...(ids.length ? [{ doctor: { userId: { in: ids } } }] : [])] },
        select: { id: true, doctorId: true, periodStart: true, amountPaise: true, consultationId: true, doctor: { select: { displayName: true } } },
    });
    const existing = new Set((await db.consultation.findMany({ where: { id: { in: ledgerRows.map((r) => r.consultationId!) } }, select: { id: true } })).map((c) => c.id));
    const ours = ledgerRows.filter((r) => candidateIds.has(r.consultationId!) || !existing.has(r.consultationId!));
    const closed = ours.length
        ? await db.doctorSettlement.findMany({ where: { OR: ours.map((r) => ({ doctorId: r.doctorId, periodStart: r.periodStart })) }, select: { doctorId: true, periodStart: true } })
        : [];
    const isClosed = (r: { doctorId: string; periodStart: Date }) => closed.some((s) => s.doctorId === r.doctorId && s.periodStart.getTime() === r.periodStart.getTime());
    // A closed month never changes: its consultations (and their rows) stay, listed for an ADJUSTMENT.
    const keptIds = new Set(ours.filter(isClosed).map((r) => r.consultationId!));
    const keptClosedMonth = ours.filter(isClosed).map((r) => ({ consultationId: r.consultationId!, doctor: r.doctor.displayName, month: monthKey(r.periodStart) }));
    const ledger = ours.filter((r) => !keptIds.has(r.consultationId!));
    const consults = candidates.filter((c) => !keptIds.has(c.id));
    const cIds = consults.map((c) => c.id);
    const tested = (c: (typeof consults)[number]) => accounts.has(c.userId);

    const openOrders: CleanupPlan['openOrders'] = [];
    for (const c of consults) {
        const label = `${c.id} (${c.status}, ${iso(c.startsAt)})`;
        if (!(FINAL as readonly string[]).includes(c.status)) blockers.push(`Not finished: ${label}. Cancel it or let it end first.`);
        if (c.refunds.some((r) => r.status === 'PENDING')) blockers.push(`Refund still in progress: ${label}`);
        for (const p of c.payments.filter((p) => p.source === 'RAZORPAY' && p.status === 'CREATED')) {
            const order = p.razorpayOrderId ?? '(no order id)';
            if (now.getTime() - p.createdAt.getTime() < LATE_PAYMENT_WINDOW_MS) blockers.push(`Razorpay order ${order} could still be paid (under 48 h old): ${label}`);
            else if (!input.allowOpenOrders) blockers.push(`Unpaid Razorpay order ${order}: ${label}. A payment on it after cleanup would have no booking; pass --allow-open-orders to remove it anyway.`);
            else openOrders.push({ consultationId: c.id, razorpayOrderId: order, amountPaise: p.amountPaise });
        }
        if (!tested(c) && !input.allowRealBookers) {
            blockers.push(`Booked by a real account ${c.user.mobile} with test doctor ${c.doctor.displayName}: ${label}. Pass --allow-real-bookers only if this was a test.`);
        }
    }

    const ledgerSummary = new Map<string, CleanupPlan['ledger'][number]>();
    for (const r of ledger) {
        const k = `${r.doctorId}|${monthKey(r.periodStart)}`;
        const s = ledgerSummary.get(k) ?? { doctorId: r.doctorId, doctor: r.doctor.displayName, month: monthKey(r.periodStart), rows: 0, amountPaise: 0 };
        s.rows++;
        s.amountPaise += r.amountPaise;
        ledgerSummary.set(k, s);
    }

    const cardPayments = consults.flatMap((c) => c.payments
        .filter((p) => p.source === 'RAZORPAY' && p.status === 'CAPTURED' && p.razorpayPaymentId)
        .map((p) => {
            const refundedPaise = p.refunds.filter((r) => r.status === 'PROCESSED').reduce((n, r) => n + r.amountPaise, 0);
            return { consultationId: c.id, razorpayPaymentId: p.razorpayPaymentId!, amountPaise: p.amountPaise, refundedPaise, netPaise: p.amountPaise - refundedPaise, bookerIsTest: tested(c) };
        }));
    const walletPart = (c: (typeof consults)[number]) => c.payments.filter((p) => p.source === 'WALLET' && p.status === 'CAPTURED').reduce((n, p) => n + p.amountPaise, 0);
    const walletPaise = consults.filter(tested).reduce((n, c) => n + walletPart(c), 0);
    const realWallet = consults.filter((c) => !tested(c) && walletPart(c) > 0).map((c) => ({ consultationId: c.id, bookerMobile: c.user.mobile, amountPaise: walletPart(c) }));

    // Future slots these bookings hold go back on sale (when no other booking still holds them).
    const slotIds = [...new Set(consults.filter((c) => c.startsAt > now).map((c) => c.slotId))];

    const promoCounts = new Map<string, number>();
    for (const c of consults) if (c.promoRedemption) promoCounts.set(c.promoRedemption.promoCodeId, (promoCounts.get(c.promoRedemption.promoCodeId) ?? 0) + 1);

    const count = async (n: Promise<number>) => n;
    const counts: Record<string, number> = cIds.length ? {
        consultations: cIds.length,
        payments: await count(db.consultationPayment.count({ where: { consultationId: { in: cIds } } })),
        refunds: await count(db.consultationRefund.count({ where: { consultationId: { in: cIds } } })),
        prescriptions: await count(db.prescription.count({ where: { consultationId: { in: cIds } } })),
        chatMessages: await count(db.consultationMessage.count({ where: { consultationId: { in: cIds } } })),
        moves: await count(db.consultationMove.count({ where: { consultationId: { in: cIds } } })),
        reviews: await count(db.doctorReview.count({ where: { consultationId: { in: cIds } } })),
        promoRedemptions: await count(db.promoRedemption.count({ where: { consultationId: { in: cIds } } })),
        instantRequests: await count(db.instantRequest.count({ where: { consultationId: { in: cIds } } })),
        notifications: await count(db.consultationNotification.count({ where: { consultationId: { in: cIds } } })),
        ledgerRows: ledger.length,
    } : { consultations: 0, ledgerRows: ledger.length };

    return {
        testAccounts: [...accounts.values()],
        unknownMobiles,
        consultations: consults.map((c) => ({
            id: c.id, status: c.status, startsAt: iso(c.startsAt), bookerMobile: c.user.mobile, bookerIsTest: tested(c),
            doctor: c.doctor.displayName, doctorIsTest: accounts.has(c.doctor.userId),
        })),
        counts,
        ledger: [...ledgerSummary.values()],
        cardPayments,
        openOrders,
        walletPaise,
        realWallet,
        keptClosedMonth,
        files: consults.flatMap((c) => c.attachments.map((a) => a.storageKey)),
        freedSlots: slotIds.length,
        blockers,
        ids: cIds,
        slotIds,
        ledgerIds: ledger.map((r) => r.id),
        promoCounts,
    };
}

export class CleanupBlocked extends Error {
    constructor(public blockers: string[]) { super(`Cleanup blocked:\n- ${blockers.join('\n- ')}`); }
}

const SERIALIZATION_RETRIES = 3;

/**
 * Plans again inside one transaction and removes everything, or nothing. `confirm` must equal the
 * number of consultations the dry run showed, so a changed list or a typo in the phones stops it.
 * Live traffic touching the same rows aborts a serializable transaction; that is retried.
 */
export async function applyCleanup(db: PrismaClient, input: CleanupInput & { confirm: number }) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await applyOnce(db, input);
        } catch (e) {
            const conflict = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034';
            if (!conflict || attempt >= SERIALIZATION_RETRIES) throw e;
        }
    }
}

async function applyOnce(db: PrismaClient, input: CleanupInput & { confirm: number }) {
    return db.$transaction(async (tx) => {
        const plan = await planCleanup(tx, input);
        if (plan.blockers.length) throw new CleanupBlocked(plan.blockers);
        if (plan.ids.length !== input.confirm) throw new CleanupBlocked([`Expected ${input.confirm} consultations, found ${plan.ids.length}: run the dry run again`]);
        const ids = plan.ids;
        const where = { consultationId: { in: ids } };
        let removed = 0;

        if (ids.length) {
            await tx.consultationRefund.deleteMany({ where });
            await tx.consultationPayment.deleteMany({ where });
            await tx.prescription.deleteMany({ where });
            await tx.consultationMessage.deleteMany({ where });
            await tx.consultationMove.deleteMany({ where });
            await tx.doctorReview.deleteMany({ where });
            await tx.promoRedemption.deleteMany({ where });
            for (const [promoCodeId, n] of plan.promoCounts) {
                await tx.promoCode.updateMany({ where: { id: promoCodeId, redeemedCount: { gte: n } }, data: { redeemedCount: { decrement: n } } });
            }
            await tx.instantRequest.deleteMany({ where });
            // Free follow-up queries point at the visit with a RESTRICT key.
            await tx.consultQuery.deleteMany({ where });
            // Notes, notifications, reminder plans, consents, record-share history, attached reports and
            // attachment rows go with the consultation (ON DELETE CASCADE). HealthRecordAccess has no
            // foreign key and stays: it is the audit trail of who opened whose records.
            removed = (await tx.consultation.deleteMany({ where: { id: { in: ids } } })).count;

            if (plan.slotIds.length) {
                const stillHeld = new Set((await tx.consultation.findMany({ where: { slotId: { in: plan.slotIds } }, select: { slotId: true } })).map((c) => c.slotId));
                const free = plan.slotIds.filter((s) => !stillHeld.has(s));
                if (free.length) await tx.slot.updateMany({ where: { id: { in: free }, status: 'BOOKED' }, data: { status: 'AVAILABLE' } });
            }
        }

        // Last, so the table lock it takes is held only until the commit right after: the ledger is
        // append-only by trigger, and switching the trigger off locks DoctorLedgerEntry. Its rows here
        // are all in months no doctor has closed (checked above); the trigger is on again before commit.
        // Needs the table owner's rights (the role that runs migrations).
        if (plan.ledgerIds.length) {
            await tx.$executeRawUnsafe('ALTER TABLE "DoctorLedgerEntry" DISABLE TRIGGER "DoctorLedgerEntry_append_only"');
            await tx.doctorLedgerEntry.deleteMany({ where: { id: { in: plan.ledgerIds } } });
            await tx.$executeRawUnsafe('ALTER TABLE "DoctorLedgerEntry" ENABLE TRIGGER "DoctorLedgerEntry_append_only"');
        }
        return { ...plan, removed };
    }, { timeout: 120_000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
