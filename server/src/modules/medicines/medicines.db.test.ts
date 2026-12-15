/**
 * Medicines, first step (real Postgres): prescription uploads and call backs from the patient,
 * worked by the team on the admin Medicines page.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDb, makePatient, makeUser, testDb } from '../consultations/test/db';
import { serve, tokenFor, useTestJwtSecret } from '../consultations/test/http';
import type { AttachmentStorage } from '../consultations/consultations.attachments';

useTestJwtSecret();

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(40, 2)]);
const TEXT = Buffer.from('not a prescription, just some text');

function fakeStorage() {
    return {
        put: vi.fn(async (_key: string, _body: Buffer, _type: string) => {}),
        remove: vi.fn(async (_key: string) => {}),
        signedUrl: vi.fn(async (key: string, seconds: number) => `https://files.test/${key}?ttl=${seconds}`),
    } satisfies AttachmentStorage;
}

describeDb('medicine requests (real Postgres)', () => {
    let svc: typeof import('./medicines.service');
    let storage: ReturnType<typeof fakeStorage>;
    let app: { url: string; close: () => Promise<void> };

    beforeAll(async () => {
        svc = await import('./medicines.service');
        const { medicineRoutes, medicineAdminRoutes } = await import('./medicines.routes');
        const express = (await import('express')).Router();
        express.use('/medicines', medicineRoutes);
        express.use('/admin/medicines', medicineAdminRoutes);
        app = await serve('/api', express);
    });
    afterAll(async () => app?.close());
    beforeEach(async () => {
        storage = fakeStorage();
        await testDb.medicineRequest.deleteMany();
    });

    const deps = () => ({ db: testDb, storage });

    describe('patient', () => {
        it('stores a prescription of several pages for a family member, privately, and lists it back', async () => {
            const user = await makeUser();
            const mother = await makePatient(user.id);
            const made = await svc.createPrescriptionRequest(user.id, { patientId: mother.id, note: '  for 30 days  ', files: [{ buffer: JPEG, originalname: 'page1.jpg' }, { buffer: PDF, originalname: 'page2.pdf' }] }, deps());

            expect(made).toMatchObject({ kind: 'PRESCRIPTION', status: 'NEW', note: 'for 30 days', patient: { id: mother.id } });
            expect(made.files.map((f) => [f.name, f.mimeType])).toEqual([['page1.jpg', 'image/jpeg'], ['page2.pdf', 'application/pdf']]);
            expect(storage.put).toHaveBeenCalledTimes(2);
            expect(storage.put.mock.calls[0][0]).toMatch(new RegExp(`^medicines/${user.id}/${made.id}/`));
            expect((await testDb.medicineRequest.findUniqueOrThrow({ where: { id: made.id } })).mobile).toBe(user.mobile);

            const { requests } = await svc.listOwnRequests(user.id, deps());
            expect(requests.map((r) => r.id)).toEqual([made.id]);
            expect(requests[0].files[0].url).toContain('ttl=3600');
        });

        it('turns away what is not a photo or PDF, too many pages, and another account\'s family member, leaving nothing stored', async () => {
            const user = await makeUser();
            const stranger = await makePatient((await makeUser()).id);
            await expect(svc.createPrescriptionRequest(user.id, { files: [{ buffer: JPEG }, { buffer: TEXT }] }, deps())).rejects.toMatchObject({ status: 415 });
            await expect(svc.createPrescriptionRequest(user.id, { files: [] }, deps())).rejects.toMatchObject({ status: 400 });
            await expect(svc.createPrescriptionRequest(user.id, { files: Array(6).fill({ buffer: JPEG }) }, deps())).rejects.toMatchObject({ status: 400 });
            await expect(svc.createPrescriptionRequest(user.id, { patientId: stranger.id, files: [{ buffer: JPEG }] }, deps())).rejects.toMatchObject({ status: 404 });
            expect(storage.put).not.toHaveBeenCalled();
            expect(await testDb.medicineRequest.count({ where: { userId: user.id } })).toBe(0);
        });

        it('removes the pages already stored when a later one fails to upload', async () => {
            const user = await makeUser();
            storage.put.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('S3 down'));
            await expect(svc.createPrescriptionRequest(user.id, { files: [{ buffer: JPEG }, { buffer: PDF }] }, deps())).rejects.toThrow('S3 down');
            expect(storage.remove).toHaveBeenCalledTimes(1);
            expect(await testDb.medicineRequest.count({ where: { userId: user.id } })).toBe(0);
        });

        it('keeps one waiting call back: asking again returns it', async () => {
            const user = await makeUser();
            const first = await svc.createCallbackRequest(user.id, { note: 'after 6 pm' }, deps());
            const again = await svc.createCallbackRequest(user.id, {}, deps());
            expect(first.alreadyWaiting).toBe(false);
            expect(again).toMatchObject({ id: first.id, alreadyWaiting: true, note: 'after 6 pm' });
            await testDb.medicineRequest.update({ where: { id: first.id }, data: { status: 'CONTACTED' } });
            expect((await svc.createCallbackRequest(user.id, {}, deps())).alreadyWaiting).toBe(false);
        });

        it('can take back a request only while it is new, and only their own; its files go too', async () => {
            const user = await makeUser();
            const other = await makeUser();
            const made = await svc.createPrescriptionRequest(user.id, { files: [{ buffer: JPEG }] }, deps());
            await expect(svc.cancelOwnRequest(other.id, made.id, deps())).rejects.toMatchObject({ status: 404 });

            const contacted = await svc.createPrescriptionRequest(user.id, { files: [{ buffer: PDF }] }, deps());
            await testDb.medicineRequest.update({ where: { id: contacted.id }, data: { status: 'CONTACTED' } });
            await expect(svc.cancelOwnRequest(user.id, contacted.id, deps())).rejects.toMatchObject({ status: 409 });

            await svc.cancelOwnRequest(user.id, made.id, deps());
            expect(await testDb.medicineRequest.findUnique({ where: { id: made.id } })).toBeNull();
            expect(storage.remove).toHaveBeenCalledWith(expect.stringContaining(made.id));
        });
    });

    describe('admin', () => {
        it('counts what is waiting, lists the queue oldest first with patient details, and records who handled it', async () => {
            const admin = await makeUser('SUPER_ADMIN');
            const user = await makeUser();
            const self = await makePatient(user.id);
            const rx = await svc.createPrescriptionRequest(user.id, { patientId: self.id, files: [{ buffer: JPEG }] }, deps());
            const cb = await svc.createCallbackRequest(user.id, {}, deps());

            expect(await svc.adminSummary({ db: testDb })).toEqual({ new: 2, prescriptions: 1, callbacks: 1 });
            const queue = await svc.adminList({ status: 'NEW' }, deps());
            expect(queue.requests.map((r) => r.id)).toEqual([rx.id, cb.id]);
            expect(queue.requests[0]).toMatchObject({ mobile: user.mobile, user: { id: user.id }, patient: { name: 'Test Patient', age: 30 } });
            expect(queue.requests[0].files[0].url).toContain('ttl=900');
            expect((await svc.adminList({ search: user.mobile.slice(2, 8) }, deps())).pagination.total).toBe(2);

            await svc.adminUpdate({ id: admin.id, name: 'Asha' }, rx.id, { status: 'CONTACTED', adminNote: 'Will deliver tomorrow' }, { db: testDb });
            const row = await testDb.medicineRequest.findUniqueOrThrow({ where: { id: rx.id } });
            expect(row).toMatchObject({ status: 'CONTACTED', adminNote: 'Will deliver tomorrow', handledById: admin.id });
            expect(await svc.adminSummary({ db: testDb })).toEqual({ new: 1, prescriptions: 0, callbacks: 1 });
            const audit = await testDb.adminAuditLog.findFirstOrThrow({ where: { entity: 'MedicineRequest', targetId: rx.id } });
            expect(audit).toMatchObject({ adminId: admin.id, action: 'MEDICINE_REQUEST_UPDATE', oldValue: { status: 'NEW', adminNote: null } });
            // The team's note stays with the team.
            expect(JSON.stringify((await svc.listOwnRequests(user.id, deps())).requests)).not.toContain('Will deliver');
        });
    });

    describe('over HTTP', () => {
        const auth = (u: { id: string; tokenVersion: number }) => ({ authorization: `Bearer ${tokenFor(u)}` });

        it('lets only a super admin use the admin routes', async () => {
            const user = await makeUser();
            const res = await fetch(`${app.url}/api/admin/medicines/summary`, { headers: auth(user) });
            expect(res.status).toBe(403);
            const admin = await makeUser('SUPER_ADMIN');
            const ok = await fetch(`${app.url}/api/admin/medicines/summary`, { headers: auth(admin) });
            expect(ok.status).toBe(200);
        });

        it('says what was wrong with a bad upload, without saving anything', async () => {
            const user = await makeUser();
            const form = new FormData();
            form.append('files', new Blob([TEXT]), 'notes.txt');
            const res = await fetch(`${app.url}/api/medicines/prescriptions`, { method: 'POST', headers: auth(user), body: form });
            expect(res.status).toBe(415);
            expect((await res.json()).error).toContain('photo');
            const none = await fetch(`${app.url}/api/medicines/prescriptions`, { method: 'POST', headers: auth(user), body: new FormData() });
            expect(none.status).toBe(400);
            expect(await testDb.medicineRequest.count({ where: { userId: user.id } })).toBe(0);
        });

        it('answers 201 for a new call back and 200 for the one already waiting', async () => {
            const user = await makeUser();
            const post = () => fetch(`${app.url}/api/medicines/callbacks`, { method: 'POST', headers: { ...auth(user), 'content-type': 'application/json' }, body: JSON.stringify({ note: 'evening' }) });
            expect((await post()).status).toBe(201);
            const again = await post();
            expect(again.status).toBe(200);
            expect((await again.json()).alreadyWaiting).toBe(true);
        });
    });
});
