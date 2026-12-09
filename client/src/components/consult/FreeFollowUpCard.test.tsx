// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FreeFollowUp } from '@/lib/consult/types';

const m = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', () => ({ default: { get: m.get, post: m.post } }));
const { FreeFollowUpCard } = await import('./FreeFollowUpCard');

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const base = { visitId: 'v1', doctorId: 'd1', patientId: 'p1' };
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
async function mount(node: React.ReactNode) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(node));
}
beforeEach(() => { m.post.mockReset(); });
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});
const button = (re: RegExp) => Array.from(document.body.querySelectorAll('button')).find((b) => re.test(b.textContent ?? ''))!;
function type(el: HTMLTextAreaElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('FreeFollowUpCard', () => {
    it('offers the free follow-up with a link to the doctor page in free mode', async () => {
        const f: FreeFollowUp = { ...base, state: 'AVAILABLE', kind: 'FREE', until: '2026-12-08', untilAt: '2026-12-08T18:30:00.000Z', doctorMissedAt: null };
        await mount(<FreeFollowUpCard freeFollowUp={f} doctorName="Dr Meera" bookingId="v1" onChange={() => {}} />);
        expect(host.textContent).toContain('at no charge by Tue, 8 Dec 2026');
        expect(host.querySelector('a')?.getAttribute('href')).toBe('/consult/doctors/d1?patientId=p1&followUpOf=v1&until=2026-12-08');
    });

    it('shows nothing on the booked follow-up itself', async () => {
        const f: FreeFollowUp = { ...base, state: 'BOOKED', kind: 'FREE', booked: { consultationId: 'c2', startsAt: '2026-12-05T05:00:00.000Z' } };
        await mount(<FreeFollowUpCard freeFollowUp={f} doctorName="Dr Meera" bookingId="c2" onChange={() => {}} />);
        expect(host.textContent).toBe('');
    });

    it('sends a query after checking its length, then reloads', async () => {
        m.post.mockResolvedValue({ data: { freeFollowUp: null }, headers: {} });
        const onChange = vi.fn();
        const f: FreeFollowUp = { ...base, state: 'QUERY', reason: 'MISSED_TWICE', canRaiseQuery: true, query: null };
        await mount(<FreeFollowUpCard freeFollowUp={f} doctorName="Dr Meera" bookingId="c3" onChange={onChange} />);
        const box = host.querySelector('textarea')!;
        await act(async () => type(box, 'short'));
        await act(async () => button(/Send query/).click());
        expect(host.textContent).toContain('at least 10');
        expect(m.post).not.toHaveBeenCalled();
        await act(async () => type(box, '  The doctor never joined either time.  '));
        await act(async () => button(/Send query/).click());
        expect(m.post).toHaveBeenCalledWith('/consult/bookings/c3/follow-up-query', { message: 'The doctor never joined either time.' });
        expect(onChange).toHaveBeenCalled();
    });

    it('shows the sent query and our reply', async () => {
        const f: FreeFollowUp = {
            ...base, state: 'QUERY', reason: 'MISSED_TWICE', canRaiseQuery: false,
            query: { status: 'RESOLVED', message: 'Doctor missed twice', reply: 'Refunded ₹500 to your wallet', createdAt: '2026-12-20T05:00:00.000Z', repliedAt: '2026-12-20T06:00:00.000Z', resolvedAt: '2026-12-20T06:00:00.000Z' },
        };
        await mount(<FreeFollowUpCard freeFollowUp={f} doctorName="Dr Meera" bookingId="v1" onChange={() => {}} />);
        expect(host.textContent).toContain('Doctor missed twice');
        expect(host.textContent).toContain('Resolved');
        expect(host.textContent).toContain('Refunded ₹500 to your wallet');
        expect(host.querySelector('textarea')).toBeNull();
    });
});
