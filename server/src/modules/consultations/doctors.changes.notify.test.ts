import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ findUnique: vi.fn(), send: vi.fn(), may: vi.fn() }));
vi.mock('../../db', () => ({ prisma: { doctorProfile: { findUnique: m.findUnique } } }));
vi.mock('../../services/wappieWhatsApp', () => ({ sendTemplateViaWhatsApp: m.send }));
vi.mock('../../services/featureFlags', () => ({ consultMayMessage: m.may }));
const { notifyDoctor } = await import('./doctors.changes');

const request = { id: 'r1', doctorId: 'd1', kind: 'PROFILE', status: 'APPROVED', reviewReason: null } as never;

beforeEach(() => {
    process.env.CONSULT_WA_TEMPLATE_DOCTOR_CHANGE = 'doctor_change';
    m.findUnique.mockResolvedValue({ displayName: 'Meera Rao', userId: 'doc-user', user: { mobile: '9000000001' } });
    m.send.mockResolvedValue({ id: 'wa-1' });
});
afterEach(() => { delete process.env.CONSULT_WA_TEMPLATE_DOCTOR_CHANGE; });

describe('doctor change WhatsApp and the consult flag', () => {
    it('off: a doctor who is not a tester gets no WhatsApp', async () => {
        m.may.mockResolvedValue(false);
        await notifyDoctor(request);
        expect(m.may).toHaveBeenCalledWith('doc-user');
        expect(m.send).not.toHaveBeenCalled();
    });

    it('on (or a tester doctor): the WhatsApp goes', async () => {
        m.may.mockResolvedValue(true);
        await notifyDoctor(request);
        expect(m.send).toHaveBeenCalledWith('9000000001', 'doctor_change', expect.any(String), expect.any(Array));
    });
});
