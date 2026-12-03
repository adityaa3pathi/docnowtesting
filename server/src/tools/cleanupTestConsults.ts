/**
 * Before launch: remove test consultations (see consultTestCleanup.ts for the rules).
 *
 *   # dry run (default): shows what would go and anything that stops it
 *   node dist/tools/cleanupTestConsults.js --phones 9876543210,9123456789 --consult-testers
 *   # then, with the number of consultations the dry run printed:
 *   node dist/tools/cleanupTestConsults.js --phones ... --consult-testers --apply --confirm 12
 *
 * Options: --phones a,b,c   test accounts (bookers or doctors), any usual phone format
 *          --consult-testers also every account on the consult flag's tester list
 *          --allow-real-bookers  include bookings a real account made with a test doctor
 *          --allow-open-orders   remove bookings with an unpaid Razorpay order over 48 h old
 *          --json           print the plan as JSON
 * Reads DATABASE_URL from server/.env, like the API. Take a database backup first.
 */
import dotenv from 'dotenv';
dotenv.config();

import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { applyCleanup, CleanupBlocked, planCleanup, type CleanupInput, type CleanupPlan } from './consultTestCleanup';

export function parseArgs(argv: string[]): CleanupInput & { apply: boolean; confirm?: number; json: boolean } {
    const value = (name: string) => {
        const i = argv.indexOf(name);
        return i >= 0 ? argv[i + 1] : undefined;
    };
    const phones = value('--phones');
    const confirm = value('--confirm');
    return {
        mobiles: phones ? phones.split(',').map((p) => p.trim()).filter(Boolean) : [],
        consultTesters: argv.includes('--consult-testers'),
        allowRealBookers: argv.includes('--allow-real-bookers'),
        allowOpenOrders: argv.includes('--allow-open-orders'),
        apply: argv.includes('--apply'),
        confirm: confirm === undefined ? undefined : Number(confirm),
        json: argv.includes('--json'),
    };
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

export function report(plan: CleanupPlan): string {
    const out: string[] = [];
    out.push(`Test accounts (${plan.testAccounts.length}): ${plan.testAccounts.map((a) => `${a.name ?? '?'} ${a.mobile} [${a.role}]`).join(', ') || 'none'}`);
    if (plan.unknownMobiles.length) out.push(`No account for: ${plan.unknownMobiles.join(', ')}`);
    out.push('', `Consultations to remove: ${plan.consultations.length}`);
    for (const c of plan.consultations) {
        out.push(`  ${c.startsAt.slice(0, 16)}  ${c.status.padEnd(15)} booker ${c.bookerMobile}${c.bookerIsTest ? '' : ' (REAL)'}  doctor ${c.doctor}${c.doctorIsTest ? ' (test)' : ''}  ${c.id}`);
    }
    out.push('', 'Rows: ' + Object.entries(plan.counts).map(([k, v]) => `${k} ${v}`).join(', '));
    if (plan.ledger.length) {
        out.push('', 'Doctor ledger rows to remove (months not closed):');
        for (const l of plan.ledger) out.push(`  ${l.month}  ${l.doctor}: ${l.rows} rows, ${rupees(l.amountPaise)}`);
    }
    if (plan.cardPayments.length) {
        out.push('', 'Card payments captured by Razorpay (refund any net amount from the Razorpay dashboard; this tool moves no money):');
        for (const p of plan.cardPayments) out.push(`  ${p.razorpayPaymentId}  paid ${rupees(p.amountPaise)}, refunded ${rupees(p.refundedPaise)}, net ${rupees(p.netPaise)}${p.bookerIsTest ? '' : '  REAL BOOKER'}  (${p.consultationId})`);
    }
    if (plan.openOrders.length) {
        out.push('', 'Unpaid Razorpay orders removed with their booking (a payment on one later has no booking: refund it):');
        for (const o of plan.openOrders) out.push(`  ${o.razorpayOrderId}  ${rupees(o.amountPaise)}  (${o.consultationId})`);
    }
    if (plan.walletPaise) out.push('', `Paid from test wallets: ${rupees(plan.walletPaise)} (wallet history is kept)`);
    if (plan.realWallet.length) {
        out.push('', 'Paid from REAL accounts\' wallets (credit back by hand):');
        for (const w of plan.realWallet) out.push(`  ${w.bookerMobile}  ${rupees(w.amountPaise)}  (${w.consultationId})`);
    }
    if (plan.keptClosedMonth.length) {
        out.push('', 'Left in place, their month is already closed (add an ADJUSTMENT in Doctor Payouts):');
        for (const k of plan.keptClosedMonth) out.push(`  ${k.month}  ${k.doctor}  (${k.consultationId})`);
    }
    if (plan.files.length) out.push('', `Uploaded files left in S3 (delete by key if wanted): ${plan.files.join(', ')}`);
    if (plan.freedSlots) out.push('', `Future slots put back on sale: ${plan.freedSlots}`);
    out.push('', plan.blockers.length ? `BLOCKED:\n- ${plan.blockers.join('\n- ')}` : `OK to apply: --apply --confirm ${plan.consultations.length}`);
    return out.join('\n');
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args.apply) {
        const plan = await planCleanup(prisma, args);
        const { ids: _ids, slotIds: _s, ledgerIds: _l, promoCounts: _p, ...shown } = plan;
        console.log(args.json ? JSON.stringify(shown, null, 2) : report(shown));
        process.exitCode = plan.blockers.length ? 2 : 0;
        return;
    }
    if (args.confirm === undefined || !Number.isInteger(args.confirm)) {
        console.error('--apply needs --confirm <number of consultations from the dry run>');
        process.exitCode = 1;
        return;
    }
    try {
        const done = await applyCleanup(prisma, { ...args, confirm: args.confirm });
        console.log(`Removed ${done.removed} consultations and ${done.ledgerIds.length} ledger rows.`);
        if (done.cardPayments.some((p) => p.netPaise > 0)) console.log('Remember the Razorpay refunds listed in the dry run.');
    } catch (e) {
        if (e instanceof CleanupBlocked) {
            console.error(e.message);
            process.exitCode = 2;
            return;
        }
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') {
            console.error('Live traffic kept changing the same rows; nothing was removed. Run it again (a quiet hour is best).');
            process.exitCode = 3;
            return;
        }
        throw e;
    }
}

if (require.main === module) {
    main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
}
