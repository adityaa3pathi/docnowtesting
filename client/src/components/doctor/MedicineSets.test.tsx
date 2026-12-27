// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MedicineSet } from '@/lib/consult/types';

const m = vi.hoisted(() => ({ medicineSets: vi.fn(), saveMedicineSet: vi.fn(), deleteMedicineSet: vi.fn(), issue: vi.fn() }));
vi.mock('@/lib/consult/api', async (orig) => ({
    ...(await orig<object>()),
    doctor: { medicineSets: m.medicineSets, saveMedicineSet: m.saveMedicineSet, deleteMedicineSet: m.deleteMedicineSet, issuePrescription: m.issue },
}));
vi.mock('./TestSelector', () => ({ TestSelector: () => null }));

const { PrescriptionBuilder } = await import('./PrescriptionBuilder');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const med = (name: string, strength = '') => ({ name, strength, dose: '1 tablet', frequency: '', doseTimes: ['MORNING' as const], foodTiming: null, durationDays: 30, duration: '', instructions: '' });
const BP: MedicineSet = { id: 's1', name: 'BP', medicines: [med('Telmisartan', '40 mg'), med('Amlodipine', '5 mg')], updatedAt: '2026-12-15T00:00:00Z' };

let root: Root;
let host: HTMLDivElement;
const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const byLabel = (label: string) => $(`[aria-label="${label}"]`);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function click(el: HTMLElement | null) {
    if (!el) throw new Error('missing element');
    await act(async () => el.click());
}
async function type(el: HTMLInputElement, value: string) {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
const names = () => [...host.querySelectorAll<HTMLInputElement>('input[id$="-name"]')].filter((i) => i.id.startsWith('rx-')).map((i) => i.value);

beforeEach(async () => {
    m.medicineSets.mockResolvedValue({ sets: [BP], max: 50 });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<PrescriptionBuilder consultationId="c1" onIssued={vi.fn()} />));
    await flush();
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
});

describe('prescription pad: saved medicine sets', () => {
    it('adds every medicine of a set in one tap, with its details, in place of the empty row', async () => {
        expect(names()).toEqual(['']);
        await click(byLabel('Add set BP: Telmisartan, Amlodipine'));
        expect(names()).toEqual(['Telmisartan', 'Amlodipine']);
        expect(($('#rx-0-strength') as HTMLInputElement).value).toBe('40 mg');
        expect(($('#rx-1-days') as HTMLInputElement).value).toBe('30');
        expect(host.textContent).toContain('Added 2 from "BP"');
        // Twice: nothing doubled.
        await click(byLabel('Add set BP: Telmisartan, Amlodipine'));
        expect(names()).toEqual(['Telmisartan', 'Amlodipine']);
        expect(host.textContent).toContain('Already on the list: Telmisartan, Amlodipine.');
    });

    it('saves the medicines on the pad as a new named set', async () => {
        m.saveMedicineSet.mockImplementation(async (body: { name: string; medicines: unknown[] }) => ({ id: 's2', updatedAt: '', ...body }));
        await type($('#rx-0-name') as HTMLInputElement, 'Metformin');
        await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Save these medicines as a set') ?? null);
        await type($('#medicine-set-name') as HTMLInputElement, 'Sugar');
        await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Save set') ?? null);
        await flush();
        expect(m.saveMedicineSet).toHaveBeenCalledWith({ name: 'Sugar', medicines: [expect.objectContaining({ name: 'Metformin' })] });
        expect(host.textContent).toContain('Saved "Sugar" with 1 medicine.');
        expect(byLabel('Add set Sugar: Metformin')).not.toBeNull();
    });
});

describe('prescription pad: either/or medicines', () => {
    it('issues one medicine with a second salt to choose from', async () => {
        m.issue.mockResolvedValue({ id: 'p1' });
        await type($('#rx-0-name') as HTMLInputElement, 'Telmisartan');
        await click(byLabel('Add another salt to medicine 1'));
        await type($('#rx-0-alt-name') as HTMLInputElement, 'Olmesartan');
        await type($('#rx-0-alt-strength') as HTMLInputElement, '20 mg');
        await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Issue prescription') ?? null);
        await click([...document.querySelectorAll('button')].filter((b) => b.textContent === 'Issue prescription').at(-1) ?? null);
        await flush();
        expect(m.issue).toHaveBeenCalledWith('c1', expect.objectContaining({
            medicines: [expect.objectContaining({ name: 'Telmisartan', alternative: { name: 'Olmesartan', strength: '20 mg' } })],
        }));
    });

    it('can remove the second salt again', async () => {
        await click(byLabel('Add another salt to medicine 1'));
        await click(byLabel('Remove the other salt from medicine 1'));
        expect($('#rx-0-alt-name')).toBeNull();
    });
});
