// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminMedicineRequest } from '@/lib/medicines/types';

const m = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn() }));
vi.mock('@/lib/api', () => ({ default: { get: m.get, put: m.put } }));
vi.mock('react-hot-toast', () => ({ default: { success: m.toastSuccess, error: m.toastError } }));

const { MedicinesView } = await import('./MedicinesView');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const RX: AdminMedicineRequest = {
    id: 'r1',
    kind: 'PRESCRIPTION',
    status: 'NEW',
    note: 'Need for 30 days',
    adminNote: null,
    mobile: '9876543210',
    createdAt: '2026-12-15T05:00:00.000Z',
    handledAt: null,
    handledBy: null,
    user: { id: 'u1', name: 'Asha', mobile: '9876543210' },
    patient: { id: 'p1', name: 'Kamla', relation: 'Mother', age: 62, gender: 'Female' },
    files: [{ id: 'f1', name: 'p1.jpg', mimeType: 'image/jpeg', sizeBytes: 10, url: 'https://files.test/p1' }, { id: 'f2', name: 'p2.pdf', mimeType: 'application/pdf', sizeBytes: 10, url: 'https://files.test/p2' }],
};
const CB: AdminMedicineRequest = { ...RX, id: 'r2', kind: 'CALLBACK', note: null, patient: null, files: [] };

let root: Root;
let host: HTMLDivElement;
const text = () => host.textContent ?? '';

async function mount() {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<MedicinesView />));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

beforeEach(() => {
    m.get.mockImplementation(async (url: string) =>
        url.endsWith('/summary')
            ? { data: { new: 2, prescriptions: 1, callbacks: 1 } }
            : { data: { requests: [RX, CB], pagination: { page: 1, limit: 20, total: 2, totalPages: 1 } } },
    );
    m.put.mockResolvedValue({ data: {} });
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
});

describe('admin Medicines page', () => {
    it('opens on the NEW queue and shows who to call, for whom, the note and every page', async () => {
        await mount();
        expect(m.get).toHaveBeenCalledWith('/admin/medicines/requests', { params: { page: 1, limit: 20, status: 'NEW' } });
        expect(host.querySelector('[data-testid="medicine-summary"]')?.textContent).toContain('New requests2');
        const [rx, cb] = host.querySelectorAll('[data-testid="medicine-request"]');
        expect(rx.textContent).toContain('Prescription');
        expect(rx.textContent).toContain('For Kamla (Mother, 62 Female)');
        expect(rx.textContent).toContain('Need for 30 days');
        expect(rx.querySelector('a[href="tel:+919876543210"]')).not.toBeNull();
        expect([...rx.querySelectorAll('a[target="_blank"]')].map((a) => a.textContent?.trim())).toEqual(['Page 1', 'Page 2 (PDF)']);
        expect(cb.textContent).toContain('Call back');
    });

    it('saves a new status and tells the sidebar to re-count', async () => {
        const recount = vi.fn();
        window.addEventListener('docnow:medicine-summary', recount);
        await mount();
        const select = host.querySelector<HTMLSelectElement>('#status-r1')!;
        await act(async () => {
            select.value = 'CONTACTED';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(m.put).toHaveBeenCalledWith('/admin/medicines/requests/r1', { status: 'CONTACTED' });
        expect(recount).toHaveBeenCalled();
        window.removeEventListener('docnow:medicine-summary', recount);
    });

    it('says so when the list cannot load', async () => {
        m.get.mockRejectedValue(new Error('down'));
        await mount();
        expect(text()).toContain('Could not load medicine requests');
    });
});
