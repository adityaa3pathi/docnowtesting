// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ConsultNote } from '@/lib/consult/types';

const saveNotes = vi.fn();
vi.mock('@/lib/consult/api', () => ({
    doctor: { saveNotes: (...args: unknown[]) => saveNotes(...args) },
    errorMessage: (e: unknown) => String(e),
}));
const { NotesForm } = await import('./NotesForm');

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
    saveNotes.mockReset();
});

const note = (over: Partial<ConsultNote> = {}): ConsultNote => ({
    complaints: null, findings: null, diagnosis: null, advice: 'Rest', followUpDays: null, followUpOn: null, followUpNote: null,
    updatedAt: '2026-12-02T05:00:00Z', ...over,
});

async function mount(n: ConsultNote, range = { min: '2026-12-03', max: '2027-12-02' }) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<NotesForm consultationId="c1" note={n} lockedReason={null} followUpRange={range} />));
}
const input = (id: string) => host!.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!;
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
const saveButton = () => [...host!.querySelectorAll('button')].find((b) => b.textContent === 'Save notes')!;
async function save() {
    await act(async () => saveButton().click());
}

describe('NotesForm follow-up', () => {
    it('saves other notes while an unchanged day is out of today\'s range, without re-sending the day', async () => {
        // The saved day (2 Dec) is before today's minimum (3 Dec): it came close, it did not change.
        saveNotes.mockResolvedValue(note({ followUpOn: '2026-12-02', advice: 'Walk daily' }));
        await mount(note({ followUpOn: '2026-12-02', followUpNote: 'BP check' }));
        const advice = host!.querySelectorAll('textarea')[3]!;
        await type(advice, 'Walk daily');
        await save();
        expect(host!.textContent).not.toContain('Pick a follow-up date from');
        expect(saveNotes).toHaveBeenCalledTimes(1);
        const body = saveNotes.mock.calls[0]![1];
        expect(body).not.toHaveProperty('followUpOn');
        expect(body).toMatchObject({ advice: 'Walk daily', followUpNote: 'BP check' });
    });

    it('checks and sends a changed day; clearing it sends null', async () => {
        saveNotes.mockResolvedValue(note({ followUpOn: '2026-12-16' }));
        await mount(note());
        await type(input('note-followup'), '2026-12-01');
        await save();
        expect(host!.textContent).toContain('Pick a follow-up date from');
        expect(saveNotes).not.toHaveBeenCalled();

        await type(input('note-followup'), '2026-12-16');
        await save();
        expect(saveNotes.mock.calls[0]![1]).toMatchObject({ followUpOn: '2026-12-16' });

        saveNotes.mockResolvedValue(note());
        await type(input('note-followup'), '');
        await save();
        expect(saveNotes.mock.calls[1]![1]).toMatchObject({ followUpOn: null, followUpNote: null });
    });

    it('stops showing an old "in N days" number once the server has cleared it', async () => {
        saveNotes.mockResolvedValueOnce(note({ followUpOn: '2026-12-16', followUpDays: null })).mockResolvedValueOnce(note({ followUpDays: null }));
        await mount(note({ followUpDays: 7 }));
        expect(host!.textContent).toContain('Saved earlier as "in 7 days"');
        await type(input('note-followup'), '2026-12-16');
        await save();
        await type(input('note-followup'), '');
        await save();
        expect(host!.textContent).not.toContain('in 7 days');
    });
});
