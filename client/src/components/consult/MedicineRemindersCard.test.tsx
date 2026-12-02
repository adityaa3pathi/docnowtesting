// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MedicineReminders } from '@/lib/consult/medicineReminders';

const get = vi.fn();
const put = vi.fn();
vi.mock('@/lib/consult/api', () => ({
    consult: {
        medicineReminders: (...args: unknown[]) => get(...args),
        setMedicineReminders: (...args: unknown[]) => put(...args),
    },
    errorMessage: (e: unknown, fallback?: string) => (e instanceof Error ? e.message : fallback ?? String(e)),
    errorStatus: (e: unknown) => (e as { status?: number })?.status,
}));
const { MedicineRemindersCard } = await import('./MedicineRemindersCard');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    get.mockReset();
    put.mockReset();
});

const view = (over: Partial<MedicineReminders> = {}): MedicineReminders => ({
    enabled: false, medicineRemindersOn: true, times: { MORNING: '08:00', AFTERNOON: '14:00', NIGHT: '22:00' },
    medicines: [
        { index: 0, title: 'Paracetamol 650 mg', dose: '1 tablet', food: 'After food', course: { slots: ['MORNING', 'NIGHT'], days: 5, first: { day: '2026-12-05', slot: 'NIGHT' }, last: { day: '2026-12-10', slot: 'MORNING' }, refillOn: null } },
        { index: 1, title: 'ORS', dose: '', food: '', course: null },
    ],
    endsOn: '2026-12-10', ended: false, today: '2026-12-05', refill: { daysBefore: 2, minCourseDays: 7 }, ...over,
});

async function mount() {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<MedicineRemindersCard bookingId="c1" />));
}
const button = (label: string) => [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

describe('MedicineRemindersCard', () => {
    it('shows each medicine with the person\'s times and turns reminders on', async () => {
        get.mockResolvedValue(view());
        put.mockResolvedValue(view({ enabled: true }));
        await mount();
        expect(host!.textContent).toContain('Morning and night (8:00 am, 10:00 pm), after food');
        expect(host!.textContent).toContain('Night of Sat, 5 Dec to morning of Thu, 10 Dec');
        expect(host!.textContent).toContain('No reminders: the prescription has no dose times');
        await act(async () => button('Remind me')!.click());
        expect(put).toHaveBeenCalledWith('c1', true);
        expect(host!.textContent).toContain('Medicine reminders on');
        expect(button('Turn off')).toBeTruthy();
    });

    it('offers no switch once the course has ended, and hides without a prescription', async () => {
        get.mockResolvedValue(view({ ended: true }));
        await mount();
        expect(host!.textContent).toContain('This course of medicines has ended.');
        expect(button('Remind me')).toBeUndefined();
        act(() => root!.unmount());
        get.mockRejectedValue({ status: 404 });
        root = createRoot(host!);
        await act(async () => root!.render(<MedicineRemindersCard bookingId="c1" />));
        expect(host!.textContent).toBe('');
    });

    it('shows the server\'s refusal', async () => {
        get.mockResolvedValue(view());
        put.mockRejectedValue(new Error('This course of medicines has ended'));
        await mount();
        await act(async () => button('Remind me')!.click());
        expect(host!.querySelector('[role="alert"]')!.textContent).toBe('This course of medicines has ended');
    });
});
