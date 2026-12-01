/**
 * Super admin: doctor settlement (P13). Mounted under /api/admin/consult/settlement.
 * Every write is audited. Screens come in P13 S2; these routes are what they call.
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../db';
import { authMiddleware, AuthRequest } from '../../middleware/auth';
import { requireSuperAdmin } from '../../middleware/adminAuth';
import { consultCsrfGuard } from '../../middleware/consultCsrf';
import { rateLimiter } from '../../middleware/rateLimiter';
import { getClientIP } from '../../utils/adminHelpers';
import { sendConsultError } from './consultations.http';
import {
    addAdjustment, closeMonth, correctContract, listContracts, markMonthPaid, monthKey, monthOverview, monthStatement,
    saveSettlementSettings, setContract, settlementSettings,
} from './consultations.settlement';

export const settlementAdminRoutes = Router();
const admin = [authMiddleware, requireSuperAdmin, consultCsrfGuard, rateLimiter(120, 60, 'consult_admin_settlement')] as const;
const fail = (res: Response, e: unknown) => sendConsultError(res, e, '[ConsultSettlement]');

/** `db` is the write's own transaction where there is one, so the change and its audit row land together. */
async function audit(req: AuthRequest, action: string, entity: string, targetId: string, newValue: object, oldValue?: object, db: Pick<typeof prisma, 'adminAuditLog'> = prisma) {
    await db.adminAuditLog.create({
        data: {
            adminId: req.adminId!,
            adminName: req.adminName || 'Admin',
            action,
            entity,
            targetId,
            oldValue: oldValue as object | undefined,
            newValue: newValue as object,
            ipAddress: getClientIP(req),
            isDestructive: false,
        },
    });
}

const doctorId = z.string().uuid();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
function params(req: AuthRequest, res: Response, withMonth = false) {
    const d = doctorId.safeParse(req.params.doctorId);
    if (!d.success) { res.status(404).json({ error: 'Not found' }); return null; }
    if (!withMonth) return { doctorId: d.data, month: '' };
    const m = month.safeParse(req.params.month);
    if (!m.success) { res.status(400).json({ error: 'Month must be YYYY-MM' }); return null; }
    return { doctorId: d.data, month: m.data };
}

settlementAdminRoutes.get('/settings', ...admin, async (_req: AuthRequest, res: Response) => {
    try { res.json(await settlementSettings()); } catch (e) { fail(res, e); }
});

settlementAdminRoutes.put('/settings', ...admin, rateLimiter(20, 3600, 'consult_settlement_settings'), async (req: AuthRequest, res: Response) => {
    try {
        const before = await settlementSettings();
        const saved = await saveSettlementSettings(req.body, req.adminId!);
        await audit(req, 'SETTLEMENT_SETTINGS_UPDATE', 'SystemConfig', 'consult_settlement', saved, before);
        res.json(saved);
    } catch (e) { fail(res, e); }
});

/** Month overview for every doctor with a contract or rows that month. */
settlementAdminRoutes.get('/months/:month', ...admin, async (req: AuthRequest, res: Response) => {
    const m = month.safeParse(req.params.month);
    if (!m.success) return res.status(400).json({ error: 'Month must be YYYY-MM' });
    try { res.json({ month: m.data, current: monthKey(new Date()), doctors: await monthOverview(m.data) }); } catch (e) { fail(res, e); }
});

settlementAdminRoutes.get('/doctors/:doctorId/contracts', ...admin, async (req: AuthRequest, res: Response) => {
    const p = params(req, res);
    if (!p) return;
    try { res.json({ contracts: await listContracts(p.doctorId) }); } catch (e) { fail(res, e); }
});

settlementAdminRoutes.put('/doctors/:doctorId/contract', ...admin, rateLimiter(60, 3600, 'consult_settlement_contract'), async (req: AuthRequest, res: Response) => {
    const p = params(req, res);
    if (!p) return;
    try {
        const saved = await setContract(p.doctorId, req.body, req.adminId!);
        await audit(req, 'DOCTOR_CONTRACT_SET', 'DoctorProfile', p.doctorId, { ...req.body, effectiveFrom: saved.effectiveFrom });
        res.json(saved);
    } catch (e) { fail(res, e); }
});

/** Fixes a typo in the contract in force while none of its months is closed; re-prices its earnings. */
settlementAdminRoutes.put('/doctors/:doctorId/contract/current', ...admin, rateLimiter(30, 3600, 'consult_settlement_contract_fix'), async (req: AuthRequest, res: Response) => {
    const p = params(req, res);
    if (!p) return;
    try {
        const r = await correctContract(p.doctorId, req.body, req.adminId!);
        await audit(req, 'DOCTOR_CONTRACT_CORRECT', 'DoctorProfile', p.doctorId, { ...req.body, contractId: r.contract.id, repriced: r.repriced }, r.before);
        res.json(r);
    } catch (e) { fail(res, e); }
});

settlementAdminRoutes.get('/doctors/:doctorId/months/:month', ...admin, async (req: AuthRequest, res: Response) => {
    const p = params(req, res, true);
    if (!p) return;
    try { res.json(await monthStatement(p.doctorId, p.month)); } catch (e) { fail(res, e); }
});

settlementAdminRoutes.post('/doctors/:doctorId/adjustments', ...admin, rateLimiter(60, 3600, 'consult_settlement_adjust'), async (req: AuthRequest, res: Response) => {
    const p = params(req, res);
    if (!p) return;
    try {
        // Audited in the same transaction, only when the row is new: a repeated request (double click,
        // retry) returns the same row and is not a second adjustment.
        const { entry: row } = await addAdjustment(p.doctorId, req.body, req.adminId!, {
            audit: (tx, e) => audit(req, 'DOCTOR_LEDGER_ADJUSTMENT', 'DoctorProfile', p.doctorId, { entryId: e.id, amountPaise: e.amountPaise, reason: e.note }, undefined, tx),
        });
        res.json(row);
    } catch (e) { fail(res, e); }
});

settlementAdminRoutes.post('/doctors/:doctorId/months/:month/close', ...admin, rateLimiter(120, 3600, 'consult_settlement_close'), async (req: AuthRequest, res: Response) => {
    const p = params(req, res, true);
    if (!p) return;
    try {
        // A repeated close returns the same row and is not a second close; the audit row commits with the close.
        const { settlement: s } = await closeMonth(p.doctorId, p.month, req.adminId!, {
            audit: (tx, c) => audit(req, 'DOCTOR_MONTH_CLOSE', 'DoctorProfile', p.doctorId, { month: p.month, settlementId: c.id, payablePaise: c.payablePaise, carryOutPaise: c.carryOutPaise }, undefined, tx),
        });
        res.json(s);
    } catch (e) { fail(res, e); }
});

settlementAdminRoutes.post('/doctors/:doctorId/months/:month/paid', ...admin, rateLimiter(120, 3600, 'consult_settlement_paid'), async (req: AuthRequest, res: Response) => {
    const p = params(req, res, true);
    if (!p) return;
    try {
        // Audited only when the month actually changes to paid, in the same transaction.
        const s = await markMonthPaid(p.doctorId, p.month, req.body, req.adminId!, {
            audit: (tx, m) => audit(req, 'DOCTOR_MONTH_PAID', 'DoctorProfile', p.doctorId, { month: p.month, settlementId: m.id, reference: m.paidReference, paidAt: m.paidAt }, undefined, tx),
        });
        res.json(s);
    } catch (e) { fail(res, e); }
});
