/**
 * Medicines, first step. Patient routes at /api/medicines, admin routes at /api/admin/medicines.
 * The patient side is behind the `medicines` flag (mounted in index.ts); the admin side is for
 * super admins only and always on, so the team can see requests from testers before launch.
 */
import { Router, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { authMiddleware, AuthRequest } from '../../middleware/auth';
import { requireSuperAdmin } from '../../middleware/adminAuth';
import { consultCsrfGuard } from '../../middleware/consultCsrf';
import { rateLimiter } from '../../middleware/rateLimiter';
import { sendConsultError } from '../consultations/consultations.http';
import { MAX_ATTACHMENT_BYTES } from '../consultations/consultations.attachments';
import { DoctorError } from '../consultations/doctors.status';
import {
    MAX_FILES_PER_PRESCRIPTION,
    adminList,
    adminSummary,
    adminUpdate,
    cancelOwnRequest,
    createCallbackRequest,
    createPrescriptionRequest,
    listOwnRequests,
} from './medicines.service';

// Pages held in memory only long enough to check them and send them to private storage.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ATTACHMENT_BYTES, files: MAX_FILES_PER_PRESCRIPTION } });

const fail = (res: Response, e: unknown) => sendConsultError(res, e, '[Medicines]');
const uuid = (v: unknown) => {
    const id = z.string().uuid().safeParse(v);
    if (!id.success) throw new DoctorError(404, 'Not found');
    return id.data;
};
const optionalText = z.string().max(2000).optional().nullable();

export const medicineRoutes = Router();
const patient = [authMiddleware, consultCsrfGuard] as const;

medicineRoutes.get('/requests', ...patient, async (req: AuthRequest, res: Response) => {
    try {
        res.json(await listOwnRequests(req.userId!));
    } catch (e) { fail(res, e); }
});

// multipart: files (1–5 photos or PDFs), patientId (optional), note (optional)
medicineRoutes.post('/prescriptions', ...patient, rateLimiter(10, 600, 'medicine_prescription'), (req: AuthRequest, res: Response) => {
    upload.array('files', MAX_FILES_PER_PRESCRIPTION)(req, res, async (err: unknown) => {
        try {
            if (err instanceof multer.MulterError) {
                const tooBig = err.code === 'LIMIT_FILE_SIZE';
                return res.status(tooBig ? 413 : 400).json({ error: tooBig ? 'Files can be up to 10 MB' : `Add up to ${MAX_FILES_PER_PRESCRIPTION} pages` });
            }
            if (err) throw err;
            const body = z.object({ patientId: z.string().optional().nullable(), note: optionalText }).safeParse(req.body ?? {});
            if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });
            const files = ((req as AuthRequest & { files?: { buffer: Buffer; originalname: string }[] }).files ?? []);
            const patientId = body.data.patientId ? uuid(body.data.patientId) : null;
            res.status(201).json(await createPrescriptionRequest(req.userId!, { patientId, note: body.data.note, files }));
        } catch (e) { fail(res, e); }
    });
});

medicineRoutes.post('/callbacks', ...patient, rateLimiter(5, 3600, 'medicine_callback'), async (req: AuthRequest, res: Response) => {
    try {
        const body = z.object({ note: optionalText }).safeParse(req.body ?? {});
        if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });
        const out = await createCallbackRequest(req.userId!, { note: body.data.note });
        res.status(out.alreadyWaiting ? 200 : 201).json(out);
    } catch (e) { fail(res, e); }
});

medicineRoutes.delete('/requests/:id', ...patient, async (req: AuthRequest, res: Response) => {
    try {
        res.json(await cancelOwnRequest(req.userId!, uuid(req.params.id)));
    } catch (e) { fail(res, e); }
});

// ── Admin ───────────────────────────────────────────────

export const medicineAdminRoutes = Router();
// The sidebar polls the summary every minute; 120/min leaves room for a few tabs.
const admin = [authMiddleware, requireSuperAdmin, rateLimiter(120, 60, 'medicine_admin')] as const;

medicineAdminRoutes.get('/summary', ...admin, async (_req: AuthRequest, res: Response) => {
    try {
        res.json(await adminSummary());
    } catch (e) { fail(res, e); }
});

const listQuery = z.object({
    status: z.enum(['NEW', 'CONTACTED', 'ORDERED', 'CLOSED']).optional(),
    kind: z.enum(['PRESCRIPTION', 'CALLBACK']).optional(),
    search: z.string().max(80).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
});

medicineAdminRoutes.get('/requests', ...admin, async (req: AuthRequest, res: Response) => {
    try {
        const q = listQuery.safeParse(req.query);
        if (!q.success) return res.status(400).json({ error: q.error.issues[0].message });
        res.json(await adminList(q.data));
    } catch (e) { fail(res, e); }
});

const updateBody = z
    .object({ status: z.enum(['NEW', 'CONTACTED', 'ORDERED', 'CLOSED']).optional(), adminNote: z.string().max(1000).nullable().optional() })
    .strict();

medicineAdminRoutes.put('/requests/:id', ...admin, async (req: AuthRequest, res: Response) => {
    try {
        const body = updateBody.safeParse(req.body ?? {});
        if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });
        res.json(await adminUpdate({ id: req.userId!, name: req.adminName || 'Admin', ip: req.ip ?? null }, uuid(req.params.id), body.data));
    } catch (e) { fail(res, e); }
});
