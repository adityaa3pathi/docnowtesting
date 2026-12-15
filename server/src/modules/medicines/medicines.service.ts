/**
 * Medicines, first step (owner, 2026-12-15): a patient sends us a prescription to get the medicines
 * from DocNow, or asks for a call back. Both land on the admin Medicines page as NEW (counted on
 * the sidebar) and the team works them by phone. The patient sees their own uploads and where each
 * stands. The full medicine shop is a later module; it will build on these rows.
 *
 * Prescriptions are health data, so they get the records vault's rules: private S3 objects, the type
 * read from the bytes, and only short signed links handed out.
 */
import { randomUUID } from 'crypto';
import type { MedicineRequestKind, MedicineRequestStatus, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../../db';
import { DoctorError } from '../consultations/doctors.status';
import { MAX_ATTACHMENT_BYTES, cleanFileName, s3AttachmentStorage, sniffType, type AttachmentStorage } from '../consultations/consultations.attachments';

export const MAX_FILES_PER_PRESCRIPTION = 5;
export const MAX_NOTE_LENGTH = 500;
/** Open prescription requests one account may have waiting at once (stops a stuck upload button flooding the team). */
export const MAX_OPEN_PRESCRIPTIONS = 10;
const PATIENT_LINK_SECONDS = 60 * 60;
const ADMIN_LINK_SECONDS = 15 * 60;
const PATIENT_LIST = 50;
export const STATUSES: readonly MedicineRequestStatus[] = ['NEW', 'CONTACTED', 'ORDERED', 'CLOSED'];

type Deps = { db?: PrismaClient; storage?: AttachmentStorage };
type Upload = { buffer: Buffer; originalname?: string };
type FileRow = { id: string; name: string; mimeType: string; sizeBytes: number; storageKey: string };

export interface MedicineFileView {
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    /** Signed, short-lived. Fetch the list again for a fresh one. */
    url: string;
}

export interface MedicineRequestView {
    id: string;
    kind: MedicineRequestKind;
    status: MedicineRequestStatus;
    note: string | null;
    createdAt: Date;
    updatedAt: Date;
    patient: { id: string; name: string; relation: string } | null;
    files: MedicineFileView[];
}

const cleanNote = (note: string | null | undefined) => {
    const t = (note ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
    if (t.length > MAX_NOTE_LENGTH) throw new DoctorError(400, `Keep the note under ${MAX_NOTE_LENGTH} characters`);
    return t || null;
};

async function fileViews(storage: AttachmentStorage, files: FileRow[], seconds: number): Promise<MedicineFileView[]> {
    return Promise.all(files.map(async (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, sizeBytes: f.sizeBytes, url: await storage.signedUrl(f.storageKey, seconds, f.name) })));
}

const patientInclude = { patient: { select: { id: true, name: true, relation: true } }, files: { orderBy: { createdAt: 'asc' } } } satisfies Prisma.MedicineRequestInclude;
type PatientRow = Prisma.MedicineRequestGetPayload<{ include: typeof patientInclude }>;

async function patientView(storage: AttachmentStorage, r: PatientRow): Promise<MedicineRequestView> {
    return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        note: r.note,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        patient: r.patient,
        files: await fileViews(storage, r.files, PATIENT_LINK_SECONDS),
    };
}

async function accountMobile(db: Pick<PrismaClient, 'user'>, userId: string) {
    const u = await db.user.findUnique({ where: { id: userId }, select: { mobile: true, deletedAt: true } });
    if (!u || u.deletedAt) throw new DoctorError(404, 'Not found');
    return u.mobile;
}

// ── Patient ─────────────────────────────────────────────

/** A prescription of 1–5 pages (photos or PDFs) for the account holder or one of their family. */
export async function createPrescriptionRequest(
    userId: string,
    input: { patientId?: string | null; note?: string | null; files: Upload[] },
    deps: Deps = {},
): Promise<MedicineRequestView> {
    const db = deps.db ?? prisma;
    const storage = deps.storage ?? s3AttachmentStorage;
    const note = cleanNote(input.note);
    if (!input.files.length) throw new DoctorError(400, 'Add a photo or PDF of the prescription');
    if (input.files.length > MAX_FILES_PER_PRESCRIPTION) throw new DoctorError(400, `Add up to ${MAX_FILES_PER_PRESCRIPTION} pages`);
    const typed = input.files.map((f) => {
        if (!f.buffer.length) throw new DoctorError(400, 'One of the files is empty');
        if (f.buffer.length > MAX_ATTACHMENT_BYTES) throw new DoctorError(413, 'Files can be up to 10 MB');
        const type = sniffType(f.buffer);
        if (!type) throw new DoctorError(415, 'Upload a photo (JPEG, PNG, WebP, HEIC) or a PDF');
        return { file: f, type };
    });
    if (input.patientId) {
        const p = await db.patient.findFirst({ where: { id: input.patientId, userId }, select: { id: true } });
        if (!p) throw new DoctorError(404, 'Not found');
    }
    const mobile = await accountMobile(db, userId);
    const open = await db.medicineRequest.count({ where: { userId, kind: 'PRESCRIPTION', status: 'NEW' } });
    if (open >= MAX_OPEN_PRESCRIPTIONS) throw new DoctorError(409, 'We are still going through your earlier prescriptions. We will call you soon.');

    const id = randomUUID();
    const files = typed.map(({ file, type }) => {
        const fileId = randomUUID();
        return { id: fileId, storageKey: `medicines/${userId}/${id}/${fileId}.${type.ext}`, name: cleanFileName(file.originalname, type.ext).replace(/^medical-record\./, 'prescription.'), mimeType: type.mime, sizeBytes: file.buffer.length, buffer: file.buffer };
    });
    const stored: string[] = [];
    try {
        for (const f of files) {
            await storage.put(f.storageKey, f.buffer, f.mimeType);
            stored.push(f.storageKey);
        }
        const row = await db.medicineRequest.create({
            data: {
                id,
                userId,
                patientId: input.patientId || null,
                kind: 'PRESCRIPTION',
                note,
                mobile,
                files: { create: files.map(({ buffer: _b, ...f }) => f) },
            },
            include: patientInclude,
        });
        return patientView(storage, row);
    } catch (e) {
        // A failed page or a failed save: don't leave orphan files in storage.
        await Promise.all(stored.map((k) => storage.remove(k).catch(() => {})));
        throw e;
    }
}

/** "Get a call back". One waiting call back at a time: asking again returns the one already waiting. */
export async function createCallbackRequest(userId: string, input: { note?: string | null }, deps: Deps = {}): Promise<MedicineRequestView & { alreadyWaiting: boolean }> {
    const db = deps.db ?? prisma;
    const storage = deps.storage ?? s3AttachmentStorage;
    const note = cleanNote(input.note);
    const mobile = await accountMobile(db, userId);
    const waiting = await db.medicineRequest.findFirst({ where: { userId, kind: 'CALLBACK', status: 'NEW' }, include: patientInclude });
    if (waiting) return { ...(await patientView(storage, waiting)), alreadyWaiting: true };
    const row = await db.medicineRequest.create({ data: { userId, kind: 'CALLBACK', note, mobile }, include: patientInclude });
    return { ...(await patientView(storage, row)), alreadyWaiting: false };
}

/** The account's own requests, newest first. */
export async function listOwnRequests(userId: string, deps: Deps = {}) {
    const db = deps.db ?? prisma;
    const storage = deps.storage ?? s3AttachmentStorage;
    const rows = await db.medicineRequest.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: PATIENT_LIST, include: patientInclude });
    return { requests: await Promise.all(rows.map((r) => patientView(storage, r))) };
}

/** Takes back a request the team has not acted on yet; its files are deleted for good. */
export async function cancelOwnRequest(userId: string, id: string, deps: Deps = {}) {
    const db = deps.db ?? prisma;
    const storage = deps.storage ?? s3AttachmentStorage;
    const row = await db.medicineRequest.findFirst({ where: { id, userId }, include: { files: true } });
    if (!row) throw new DoctorError(404, 'Not found');
    if (row.status !== 'NEW') throw new DoctorError(409, 'Our team is already working on this one. Call us to change it.');
    const gone = await db.medicineRequest.deleteMany({ where: { id, userId, status: 'NEW' } });
    if (gone.count === 0) throw new DoctorError(409, 'Our team is already working on this one. Call us to change it.');
    await Promise.all(row.files.map((f) => storage.remove(f.storageKey).catch(() => {})));
    return { id, removed: true };
}

// ── Admin ───────────────────────────────────────────────

const adminInclude = {
    user: { select: { id: true, name: true, mobile: true } },
    patient: { select: { id: true, name: true, relation: true, age: true, gender: true } },
    handledBy: { select: { id: true, name: true } },
    files: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.MedicineRequestInclude;

export interface AdminListQuery {
    status?: MedicineRequestStatus;
    kind?: MedicineRequestKind;
    search?: string;
    page?: number;
    limit?: number;
}

/** Waiting requests for the sidebar badge and the page header. */
export async function adminSummary(deps: Pick<Deps, 'db'> = {}) {
    const db = deps.db ?? prisma;
    const groups = await db.medicineRequest.groupBy({ by: ['kind'], where: { status: 'NEW' }, _count: { _all: true } });
    const of = (k: MedicineRequestKind) => groups.find((g) => g.kind === k)?._count._all ?? 0;
    const prescriptions = of('PRESCRIPTION');
    const callbacks = of('CALLBACK');
    return { new: prescriptions + callbacks, prescriptions, callbacks };
}

export async function adminList(q: AdminListQuery, deps: Deps = {}) {
    const db = deps.db ?? prisma;
    const storage = deps.storage ?? s3AttachmentStorage;
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(100, Math.max(1, q.limit ?? 20));
    const search = q.search?.trim();
    const where: Prisma.MedicineRequestWhereInput = {
        ...(q.status ? { status: q.status } : {}),
        ...(q.kind ? { kind: q.kind } : {}),
        ...(search
            ? { OR: [{ mobile: { contains: search } }, { user: { name: { contains: search, mode: 'insensitive' } } }, { patient: { name: { contains: search, mode: 'insensitive' } } }] }
            : {}),
    };
    const [rows, total] = await Promise.all([
        // Waiting ones first, oldest of them on top: the team works the queue in order.
        db.medicineRequest.findMany({ where, include: adminInclude, orderBy: [{ createdAt: q.status === 'NEW' ? 'asc' : 'desc' }], skip: (page - 1) * limit, take: limit }),
        db.medicineRequest.count({ where }),
    ]);
    const requests = await Promise.all(
        rows.map(async (r) => ({
            id: r.id,
            kind: r.kind,
            status: r.status,
            note: r.note,
            adminNote: r.adminNote,
            mobile: r.mobile,
            createdAt: r.createdAt,
            handledAt: r.handledAt,
            handledBy: r.handledBy,
            user: r.user,
            patient: r.patient,
            files: await fileViews(storage, r.files, ADMIN_LINK_SECONDS),
        })),
    );
    return { requests, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function adminUpdate(
    admin: { id: string; name: string; ip?: string | null },
    id: string,
    input: { status?: MedicineRequestStatus; adminNote?: string | null },
    deps: Pick<Deps, 'db'> = {},
) {
    const db = deps.db ?? prisma;
    if (input.status === undefined && input.adminNote === undefined) throw new DoctorError(400, 'Nothing to change');
    const adminNote = input.adminNote === undefined ? undefined : (input.adminNote ?? '').trim().slice(0, 1000) || null;
    return db.$transaction(async (tx) => {
        const before = await tx.medicineRequest.findUnique({ where: { id }, select: { id: true, status: true, adminNote: true } });
        if (!before) throw new DoctorError(404, 'Not found');
        const statusChanged = input.status !== undefined && input.status !== before.status;
        const updated = await tx.medicineRequest.update({
            where: { id },
            data: {
                ...(input.status !== undefined ? { status: input.status } : {}),
                ...(adminNote !== undefined ? { adminNote } : {}),
                ...(statusChanged ? { handledById: admin.id, handledAt: new Date() } : {}),
            },
            select: { id: true, status: true, adminNote: true, handledAt: true },
        });
        await tx.adminAuditLog.create({
            data: {
                adminId: admin.id,
                adminName: admin.name,
                action: 'MEDICINE_REQUEST_UPDATE',
                entity: 'MedicineRequest',
                targetId: id,
                oldValue: { status: before.status, adminNote: before.adminNote },
                newValue: { status: updated.status, adminNote: updated.adminNote },
                ipAddress: admin.ip ?? null,
            },
        });
        return updated;
    });
}

/** Account deletion: the storage keys to remove once the rows are gone. */
export async function medicineFilesOf(tx: Pick<Prisma.TransactionClient, 'medicineRequestFile'>, userId: string) {
    return tx.medicineRequestFile.findMany({ where: { request: { userId } }, select: { storageKey: true } });
}
