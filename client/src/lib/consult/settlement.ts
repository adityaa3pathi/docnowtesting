/**
 * Doctor settlement (P13 S2): types and pure helpers for the doctor's Earnings page and the super
 * admin's Doctor Payouts page. The server owns every money rule; this file only formats and converts.
 * Amounts are integer paise; months are IST calendar months (YYYY-MM).
 */

export type PayModel = 'COMMISSION' | 'PAYROLL' | 'SUBSCRIPTION';
export type PayrollBasis = 'MONTHLY' | 'HOURLY';
export type LedgerKind = 'CONSULT_EARNING' | 'NO_SHOW_PENALTY' | 'PAYROLL' | 'SUBSCRIPTION_FEE' | 'SUBSCRIPTION_EXTRA' | 'ADJUSTMENT';
export type MonthStatus = 'OPEN' | 'CLOSED' | 'PAID';

export interface ContractTerms {
    model: PayModel;
    commissionBps: number | null;
    payrollBasis: PayrollBasis | null;
    monthlySalaryPaise: number | null;
    hourlyRatePaise: number | null;
    subscriptionFeePaise: number | null;
    includedConsults: number | null;
    extraConsultPaise: number | null;
}

export interface ContractVersion extends ContractTerms {
    id: string;
    effectiveFrom: string;
    startsAt: string;
    createdAt?: string;
    updatedAt?: string;
}

export interface Totals {
    consultCount: number;
    earningsPaise: number;
    penaltiesPaise: number;
    payrollPaise: number;
    subscriptionPaise: number;
    adjustmentsPaise: number;
    carryInPaise: number;
    totalPaise: number;
    payablePaise: number;
    carryOutPaise: number;
}

/** One ledger row as the doctor sees it (the admin's has more fields). */
export interface LedgerRow {
    id: string;
    kind: LedgerKind;
    eventAt: string;
    amountPaise: number;
    consultationId: string | null;
    feePaise: number | null;
    gatewayPaise: number | null;
    penaltyNumber: number | null;
    quantity: number | null;
    note: string | null;
    /** The pay model of the contract that priced this row (it can differ from the month's). */
    model?: PayModel | null;
}

export interface AdminLedgerRow extends LedgerRow {
    periodStart: string;
    discountPaise: number | null;
    cardPaise: number | null;
    docnowPaise: number | null;
    removalFlag: boolean;
    contractId: string | null;
    createdAt: string;
}

/** A month-end row worked out now for an open month: an estimate until the month closes. */
export interface PlannedRow {
    kind: LedgerKind;
    amountPaise: number;
    quantity: number | null;
    note: string;
}

export interface SubscriptionUsage {
    used: number;
    included: number;
}

export interface DoctorMonth {
    month: string;
    status: MonthStatus;
    contract: ContractTerms | null;
    totals: Totals;
    paid: { paidAt: string; reference: string } | null;
    entries: LedgerRow[];
    planned: PlannedRow[];
    usage: SubscriptionUsage | null;
}

export interface AdminSettlement extends Totals {
    id: string;
    status: 'CLOSED' | 'PAID';
    periodStart: string;
    periodEnd: string;
    closedAt: string;
    paidAt: string | null;
    paidReference: string | null;
    paidMarkedAt: string | null;
}

export interface AdminMonthStatement {
    doctor: { id: string; displayName: string };
    month: string;
    status: MonthStatus;
    closable: boolean;
    earlierMonthOpen: boolean;
    firstOpenMonth: string | null;
    /** Before the doctor's first month with anything to settle: nothing to close here. */
    beforeStart: boolean;
    settlement: AdminSettlement | null;
    contract: ContractTerms | null;
    /** Null for a closed month: its totals are on `settlement`. */
    totals: Totals | null;
    entries: AdminLedgerRow[];
    planned: PlannedRow[];
    usage: SubscriptionUsage | null;
}

export interface PayoutRow {
    doctorId: string;
    doctorName: string;
    doctorStatus: string;
    status: MonthStatus;
    model: PayModel | null;
    consultCount: number;
    totalPaise: number;
    payablePaise: number;
    carryOutPaise: number;
    removalFlag: boolean;
    /** No-show penalty rows in this month's statement. */
    penaltyCount: number;
    closable: boolean;
    earlierMonthOpen: boolean;
    firstOpenMonth: string | null;
    paidAt: string | null;
    paidReference: string | null;
}

export interface PayoutOverview {
    month: string;
    current: string;
    doctors: PayoutRow[];
}

export interface SettlementSettings {
    gatewayFeeBps: number;
    gatewayGstBps: number;
    penaltyFirstPaise: number;
    penaltyFirstCount: number;
    penaltyLaterPaise: number;
    removalAfter: number;
    docnowGstin: string | null;
}

export type ContractInput =
    | { model: 'COMMISSION'; commissionBps: number }
    | { model: 'PAYROLL'; payrollBasis: 'MONTHLY'; monthlySalaryPaise: number }
    | { model: 'PAYROLL'; payrollBasis: 'HOURLY'; hourlyRatePaise: number }
    | { model: 'SUBSCRIPTION'; subscriptionFeePaise: number; includedConsults: number; extraConsultPaise: number };

/** Reference the server stores when a closed month had nothing to transfer. */
export const NOTHING_DUE = 'NOTHING_DUE';

// ── Money ───────────────────────────────────────────────

const wholeRupees = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const rupeesAndPaise = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹ with Indian digit grouping, paise as two digits when there are any; a negative amount gets a real minus sign. */
export function money(paise: number): string {
    const abs = Math.abs(paise);
    const text = `₹${(abs % 100 ? rupeesAndPaise : wholeRupees).format(abs / 100)}`;
    return paise < 0 ? `−${text}` : text;
}

/** Same, with a + on positive amounts, for rows that add to or take from the payout. */
export function signedMoney(paise: number): string {
    return paise > 0 ? `+${money(paise)}` : money(paise);
}

/**
 * Rupees typed by a person ("30,000", "499.5") to whole paise. Null when it is not a plain amount
 * with at most two decimals. Never goes through floating point for the paise.
 */
export function rupeesToPaise(text: string): number | null {
    const t = text.replace(/[,\s₹]/g, '');
    const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
    if (!m) return null;
    return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** Paise back to what a person would type: "30000", "499.50". */
export function paiseToRupeesText(paise: number | null | undefined): string {
    if (paise == null) return '';
    const whole = Math.floor(paise / 100);
    const rest = paise % 100;
    return rest ? `${whole}.${String(rest).padStart(2, '0')}` : String(whole);
}

/** "20" or "12.5" (%) to basis points; at most two decimals. */
export function percentToBps(text: string): number | null {
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
    if (!m) return null;
    return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export function bpsToPercentText(bps: number | null | undefined): string {
    if (bps == null) return '';
    const whole = Math.floor(bps / 100);
    const rest = bps % 100;
    if (!rest) return String(whole);
    return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

// ── Contracts in words ──────────────────────────────────

export const MODEL_LABEL: Record<PayModel, string> = { COMMISSION: 'Commission', PAYROLL: 'Payroll', SUBSCRIPTION: 'Subscription' };

/** "Commission 20%", "Salary ₹30,000/month", "₹500/hour online", "₹2,000 for 20 consults, ₹100 per extra". */
export function contractInWords(k: ContractTerms | null | undefined): string {
    if (!k) return 'No contract yet';
    if (k.model === 'COMMISSION') return `Commission ${bpsToPercentText(k.commissionBps ?? 0)}%`;
    if (k.model === 'PAYROLL') {
        return k.payrollBasis === 'HOURLY'
            ? `${money(k.hourlyRatePaise ?? 0)}/hour online`
            : `Salary ${money(k.monthlySalaryPaise ?? 0)}/month`;
    }
    const n = k.includedConsults ?? 0;
    return `${money(k.subscriptionFeePaise ?? 0)} for ${n} ${n === 1 ? 'consult' : 'consults'}, ${money(k.extraConsultPaise ?? 0)} per extra`;
}

/** One line on what the contract means for each consult, for the doctor. */
export function contractExplained(k: ContractTerms | null | undefined): string {
    if (!k) return 'Your pay terms have not been set yet. Your consults are kept and counted once they are.';
    if (k.model === 'COMMISSION') return `You get the consult fee less DocNow's ${bpsToPercentText(k.commissionBps ?? 0)}% commission. Promo discounts and card charges are DocNow's.`;
    if (k.model === 'PAYROLL') {
        return k.payrollBasis === 'HOURLY'
            ? 'You are paid for your time online. Consult fees go to DocNow.'
            : 'You are paid a fixed monthly salary. Consult fees go to DocNow.';
    }
    return 'You keep each consult fee less card charges, and pay a monthly plan fee for the included consults. Extra consults are charged per consult; unused ones do not carry over.';
}

// ── Rows ────────────────────────────────────────────────

const ordinal = (n: number) => {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

/** "12 h 30 min" from seconds. */
export function hoursText(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h === 0) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
}

type RowLike = Pick<LedgerRow, 'kind' | 'amountPaise' | 'feePaise' | 'gatewayPaise' | 'penaltyNumber' | 'quantity' | 'note'> & { model?: PayModel | null };

/** Rows written when a month closes: they belong to the month, not to a day in it. */
export const isMonthEndRow = (kind: LedgerKind) => kind === 'PAYROLL' || kind === 'SUBSCRIPTION_FEE' || kind === 'SUBSCRIPTION_EXTRA';

/**
 * A plain label and an optional detail line for one row. A consult is explained by the model that
 * priced it (`r.model`), falling back to the month's contract model.
 */
export function rowLabel(r: RowLike, monthModel?: PayModel | null): { label: string; detail?: string } {
    const model = r.model ?? monthModel;
    switch (r.kind) {
        case 'CONSULT_EARNING': {
            if (r.feePaise == null) return { label: 'Consultation' };
            if (model === 'PAYROLL') return { label: 'Consultation', detail: `Fee ${money(r.feePaise)}, covered by your pay` };
            const less = r.feePaise - r.amountPaise;
            if (less <= 0) return { label: 'Consultation', detail: `Fee ${money(r.feePaise)}` };
            const what = model === 'SUBSCRIPTION' ? 'card charges' : model === 'COMMISSION' ? 'commission' : 'deductions';
            return { label: 'Consultation', detail: `Fee ${money(r.feePaise)} less ${money(less)} ${what}` };
        }
        case 'NO_SHOW_PENALTY':
            return { label: 'No-show penalty', detail: r.penaltyNumber ? `${ordinal(r.penaltyNumber)} no-show that month` : undefined };
        case 'PAYROLL':
            // The server writes "Hours online" (quantity = seconds) or "Monthly salary (11 of 30 days)".
            if (r.note?.startsWith('Hours online')) return { label: 'Hours online', detail: r.quantity != null ? hoursText(r.quantity) : undefined };
            return { label: 'Monthly salary', detail: /\((.+)\)/.exec(r.note ?? '')?.[1] };
        case 'SUBSCRIPTION_FEE':
            return { label: 'Subscription fee', detail: r.note ?? undefined };
        case 'SUBSCRIPTION_EXTRA':
            return { label: 'Extra consults', detail: r.note ?? undefined };
        case 'ADJUSTMENT':
            return { label: r.note === 'Contract corrected' ? 'Correction to your pay terms' : 'Adjustment', detail: r.note && r.note !== 'Contract corrected' ? r.note : undefined };
    }
}

// ── Status ──────────────────────────────────────────────

export function statusText(status: MonthStatus, paid: { paidAt: string | null; reference: string | null } | null): { label: string; tone: 'info' | 'warning' | 'success' | 'muted' } {
    if (status === 'OPEN') return { label: 'Open (estimate)', tone: 'info' };
    if (status === 'CLOSED') return { label: 'Closed, awaiting transfer', tone: 'warning' };
    if (paid?.reference === NOTHING_DUE) return { label: 'Closed, nothing to pay', tone: 'muted' };
    return { label: paid?.paidAt ? `Paid on ${istDate(paid.paidAt)}` : 'Paid', tone: 'success' };
}

// ── IST months ──────────────────────────────────────────

const IST_MS = 330 * 60_000;

/** YYYY-MM of the IST month holding `d`. */
export function istMonth(d: Date = new Date()): string {
    return new Date(d.getTime() + IST_MS).toISOString().slice(0, 7);
}

/** YYYY-MM-DD of the IST day holding `d`. */
export function istDayKey(d: Date = new Date()): string {
    return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
}

export function shiftMonth(month: string, by: number): string {
    const [y, m] = month.split('-').map(Number);
    const total = y * 12 + (m - 1) + by;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** The `count` months up to and including `latest`, newest first. */
export function recentMonths(latest: string, count: number): string[] {
    return Array.from({ length: count }, (_, i) => shiftMonth(latest, -i));
}

export function isMonthKey(text: string | null | undefined): text is string {
    return !!text && /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
}

const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const shortDayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/** "November 2026". */
export function monthName(month: string): string {
    return monthFormat.format(new Date(`${month}-01T00:00:00Z`));
}

export const istDate = (iso: string) => dayFormat.format(new Date(iso));
export const istShortDate = (iso: string) => shortDayFormat.format(new Date(iso));

/** The first day after the month, as YYYY-MM-DD: the earliest a transfer for it can be dated. */
export function dayAfterMonth(month: string): string {
    return `${shiftMonth(month, 1)}-01`;
}

/** A doctor's first contract starts at the epoch: it covers everything not yet settled. */
export const isFirstContract = (k: Pick<ContractVersion, 'effectiveFrom'>) => new Date(k.effectiveFrom).getTime() === 0;

// ── Statement CSV ───────────────────────────────────────

/** A text cell: quoted, and a leading = + - @ made harmless so a spreadsheet never runs it. */
function textCell(v: string): string {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return `"${safe.replace(/"/g, '""')}"`;
}
/** An amount cell: plain rupees with two decimals, so spreadsheets can add them up. */
const amountCell = (paise: number) => (paise / 100).toFixed(2);

/**
 * The doctor's statement for one month as CSV: what the page shows, in rupees. An open month's
 * month-end rows are marked as estimates.
 */
export function statementCsv(m: DoctorMonth, doctorName: string): string {
    const model = m.contract?.model ?? null;
    const lines: string[] = [];
    const meta = (k: string, v: string) => lines.push(`${textCell(k)},${textCell(v)}`);
    meta('DocNow earnings statement', monthName(m.month));
    meta('Doctor', doctorName);
    meta('Pay terms', contractInWords(m.contract));
    meta('Status', statusText(m.status, m.paid ? { paidAt: m.paid.paidAt, reference: m.paid.reference } : null).label);
    if (m.paid && m.paid.reference !== NOTHING_DUE) meta('Bank reference', m.paid.reference);
    if (m.usage) meta('Plan consults', `used ${m.usage.used} of ${m.usage.included}`);
    lines.push('');
    lines.push(['Date', 'Item', 'Detail', 'Amount (INR)'].map(textCell).join(','));
    for (const r of m.entries) {
        const { label, detail } = rowLabel(r, model);
        const when = isMonthEndRow(r.kind) ? 'Month end' : istDayKey(new Date(r.eventAt));
        lines.push([textCell(when), textCell(label), textCell(detail ?? ''), amountCell(r.amountPaise)].join(','));
    }
    for (const r of m.planned) {
        const { label, detail } = rowLabel({ ...r, feePaise: null, gatewayPaise: null, penaltyNumber: null }, model);
        lines.push([textCell('Month end'), textCell(`${label} (estimate)`), textCell(detail ?? ''), amountCell(r.amountPaise)].join(','));
    }
    lines.push('');
    const t = m.totals;
    const total = (k: string, paise: number) => lines.push(`${textCell(k)},,,${amountCell(paise)}`);
    total('Consult earnings', t.earningsPaise);
    total('Penalties', t.penaltiesPaise);
    if (t.payrollPaise) total('Salary or hours', t.payrollPaise);
    if (t.subscriptionPaise) total('Subscription fee and extras', t.subscriptionPaise);
    total('Adjustments', t.adjustmentsPaise);
    total('Carried in from last month', t.carryInPaise);
    total('Payable', t.payablePaise);
    total('Carried to next month', t.carryOutPaise);
    return `${lines.join('\r\n')}\r\n`;
}

/** Saves text as a file from the browser. */
export function saveTextFile(text: string, filename: string, type = 'text/csv;charset=utf-8') {
    // BOM so Excel reads ₹ and names as UTF-8.
    const blob = new Blob(['﻿', text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A fresh id for one dialog's request, so a double click or retry writes one row. */
export function newRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ── Contract form ───────────────────────────────────────

export type ContractKind = 'COMMISSION' | 'MONTHLY' | 'HOURLY' | 'SUBSCRIPTION';
export interface ContractForm {
    kind: ContractKind;
    commission: string;
    salary: string;
    hourly: string;
    fee: string;
    included: string;
    extra: string;
}

export const EMPTY_CONTRACT_FORM: ContractForm = { kind: 'COMMISSION', commission: '', salary: '', hourly: '', fee: '', included: '', extra: '' };

export function contractToForm(k: ContractTerms | null | undefined): ContractForm {
    if (!k) return EMPTY_CONTRACT_FORM;
    const kind: ContractKind = k.model === 'PAYROLL' ? (k.payrollBasis === 'HOURLY' ? 'HOURLY' : 'MONTHLY') : k.model;
    return {
        kind,
        commission: bpsToPercentText(k.commissionBps),
        salary: paiseToRupeesText(k.monthlySalaryPaise),
        hourly: paiseToRupeesText(k.hourlyRatePaise),
        fee: paiseToRupeesText(k.subscriptionFeePaise),
        included: k.includedConsults == null ? '' : String(k.includedConsults),
        extra: paiseToRupeesText(k.extraConsultPaise),
    };
}

const MAX_RUPEES_PAISE = 100_000_000;

/** Only the chosen model's fields, in paise and basis points; or the first problem. */
export function contractFormToInput(f: ContractForm): { input: ContractInput } | { field: keyof ContractForm; error: string } {
    const amount = (field: 'salary' | 'hourly' | 'fee' | 'extra') => {
        const p = rupeesToPaise(f[field]);
        return p == null || p > MAX_RUPEES_PAISE ? null : p;
    };
    if (f.kind === 'COMMISSION') {
        const bps = percentToBps(f.commission);
        if (bps == null || bps > 10_000) return { field: 'commission', error: 'Enter a percentage from 0 to 100, e.g. 20' };
        return { input: { model: 'COMMISSION', commissionBps: bps } };
    }
    if (f.kind === 'MONTHLY') {
        const p = amount('salary');
        if (p == null) return { field: 'salary', error: 'Enter the monthly salary in rupees' };
        return { input: { model: 'PAYROLL', payrollBasis: 'MONTHLY', monthlySalaryPaise: p } };
    }
    if (f.kind === 'HOURLY') {
        const p = amount('hourly');
        if (p == null) return { field: 'hourly', error: 'Enter the hourly rate in rupees' };
        return { input: { model: 'PAYROLL', payrollBasis: 'HOURLY', hourlyRatePaise: p } };
    }
    const fee = amount('fee');
    if (fee == null) return { field: 'fee', error: 'Enter the monthly fee in rupees' };
    const included = /^\d{1,5}$/.test(f.included.trim()) ? Number(f.included) : null;
    if (included == null || included > 10_000) return { field: 'included', error: 'Enter a whole number of consults' };
    const extra = amount('extra');
    if (extra == null) return { field: 'extra', error: 'Enter the price per extra consult in rupees' };
    return { input: { model: 'SUBSCRIPTION', subscriptionFeePaise: fee, includedConsults: included, extraConsultPaise: extra } };
}
