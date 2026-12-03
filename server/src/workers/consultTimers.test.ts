import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    settleNoShows: vi.fn(), closeStaleCalls: vi.fn(), sendDueNotices: vi.fn(), sendDuePushes: vi.fn(),
    sendDueFollowUps: vi.fn(), sendDueMedicineReminders: vi.fn(), consultMessageScope: vi.fn(),
}));
vi.mock('../db', () => ({ prisma: { tag: 'prisma' } }));
vi.mock('../modules/consultations/consultations.noShow', () => ({ settleNoShows: m.settleNoShows }));
vi.mock('../modules/consultations/consultations.staleCalls', () => ({ closeStaleCalls: m.closeStaleCalls }));
vi.mock('../modules/consultations/consultations.notifications', () => ({ sendDueNotices: m.sendDueNotices }));
vi.mock('../modules/consultations/consultations.push', () => ({ sendDuePushes: m.sendDuePushes }));
vi.mock('../modules/consultations/consultations.followUps', () => ({ sendDueFollowUps: m.sendDueFollowUps }));
vi.mock('../modules/consultations/consultations.medicineReminders', () => ({ sendDueMedicineReminders: m.sendDueMedicineReminders }));
vi.mock('../services/featureFlags', () => ({ consultMessageScope: m.consultMessageScope }));
const { runConsultTimers } = await import('./consultTimers');

const senders = [m.sendDueNotices, m.sendDuePushes, m.sendDueFollowUps, m.sendDueMedicineReminders];

beforeEach(() => {
    m.settleNoShows.mockResolvedValue({ doctors: 0, patients: 0 });
    m.closeStaleCalls.mockResolvedValue({ closed: 0 });
    for (const s of senders) s.mockResolvedValue({ sent: 0, failed: 0 });
});

describe('consult timers and the consult flag (read every run)', () => {
    it('off with no testers: no message job runs, but no-shows and stale calls are still settled', async () => {
        m.consultMessageScope.mockResolvedValue({ skip: true });
        const out = await runConsultTimers();
        for (const s of senders) expect(s).not.toHaveBeenCalled();
        expect(m.settleNoShows).toHaveBeenCalledTimes(1);
        expect(m.closeStaleCalls).toHaveBeenCalledTimes(1);
        expect(out.pushes).toEqual({ sent: 0, failed: 0 });
    });

    it('off with testers: every message job gets the testers-only scope', async () => {
        const scope = { where: { userId: { in: ['t'] } }, userIds: new Set(['t']), mobiles: new Set(['9000000000']) };
        m.consultMessageScope.mockResolvedValue({ skip: false, scope });
        await runConsultTimers();
        for (const s of senders) expect(s).toHaveBeenCalledWith(expect.objectContaining({ scope }));
    });

    it('on: every message job runs without a limit', async () => {
        m.consultMessageScope.mockResolvedValue({ skip: false });
        await runConsultTimers();
        for (const s of senders) expect(s).toHaveBeenCalledWith(expect.objectContaining({ scope: undefined }));
    });

    it('a switch takes effect on the next run, no restart', async () => {
        m.consultMessageScope.mockResolvedValueOnce({ skip: true }).mockResolvedValueOnce({ skip: false });
        await runConsultTimers();
        expect(m.sendDuePushes).not.toHaveBeenCalled();
        await runConsultTimers();
        expect(m.sendDuePushes).toHaveBeenCalledTimes(1);
    });
});
