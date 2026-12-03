import { describe, expect, it } from 'vitest';
import { audienceProblem, cleanAudience, countLine, describeAudience, needsTypedConfirm, parseList, PRESETS } from './audience';
import { cut, expiryProblem, formatIst, fromIstInput, linkLabel, openRate, readsLikeOffer, toIstInput } from './format';

describe('cleanAudience', () => {
    it('drops empty groups and keeps the recent-payer rule on by default', () => {
        expect(cleanAudience({ service: [], promo: {}, source: { camp: false }, app: { minVersion: ' ' }, signedUp: { from: '' } }, 'PROMOTIONAL'))
            .toEqual({ role: 'PATIENTS', excludeRecentPayers: true });
    });

    it('keeps only the fields the lifecycle stage uses', () => {
        expect(cleanAudience({ lifecycle: { stage: 'LAPSED', lapsedDays: 90, newWithinDays: 30 } }, 'PROMOTIONAL').lifecycle).toEqual({ stage: 'LAPSED', lapsedDays: 90 });
        expect(cleanAudience({ lifecycle: { stage: 'NEW', newWithinDays: 30, newAfterDays: 0 } }, 'PROMOTIONAL').lifecycle).toEqual({ stage: 'NEW', newWithinDays: 30 });
        expect(cleanAudience({ lifecycle: { stage: 'REPEAT', lapsedDays: 90 } }, 'PROMOTIONAL').lifecycle).toEqual({ stage: 'REPEAT' });
    });

    it('drops age and gender for service updates, and doctors for offers', () => {
        const a = cleanAudience({ ageBands: ['60+'], genders: ['FEMALE'], role: 'DOCTORS' }, 'SERVICE');
        expect(a).toEqual({ role: 'DOCTORS', excludeRecentPayers: true });
        expect(cleanAudience({ ageBands: ['60+'], role: 'DOCTORS' }, 'PROMOTIONAL')).toEqual({ role: 'PATIENTS', ageBands: ['60+'], excludeRecentPayers: true });
    });

    it('keeps an explicit "include recent payers"', () => {
        expect(cleanAudience({ excludeRecentPayers: false }, 'PROMOTIONAL').excludeRecentPayers).toBe(false);
    });

    it('every preset is a valid offer audience', () => {
        for (const p of PRESETS) expect(audienceProblem(cleanAudience(p.audience, 'PROMOTIONAL'), 'PROMOTIONAL')).toBeNull();
    });
});

describe('audienceProblem (same words as the server)', () => {
    it('refuses doctors for offers', () => {
        expect(audienceProblem({ role: 'DOCTORS' }, 'PROMOTIONAL')).toMatch(/service updates only/);
        expect(audienceProblem({ role: 'DOCTORS' }, 'SERVICE')).toBeNull();
    });
    it('checks the lifecycle numbers', () => {
        expect(audienceProblem({ lifecycle: { stage: 'NEW' } }, 'PROMOTIONAL')).toMatch(/how recently/);
        expect(audienceProblem({ lifecycle: { stage: 'NEW', newWithinDays: 10, newAfterDays: 10 } }, 'PROMOTIONAL')).toMatch(/fewer days/);
    });
    it('names bad pincodes and mobiles', () => {
        expect(audienceProblem({ pincodes: ['226010', '2', 'abc'] }, 'PROMOTIONAL')).toBe('Not a pincode: 2, abc');
        expect(audienceProblem({ mobiles: ['9876543210', '+919876543210', '12345'] }, 'SERVICE')).toBe('Not a mobile number: 12345');
    });
    it('checks the app version and sign-up range', () => {
        expect(audienceProblem({ app: { minVersion: '1.1' } }, 'PROMOTIONAL')).toMatch(/1\.6\.0/);
        expect(audienceProblem({ signedUp: { from: '2026-12-01', to: '2026-11-01' } }, 'PROMOTIONAL')).toMatch(/after/);
    });
});

describe('lists and counts', () => {
    it('parses pasted lists on commas, spaces and lines, without repeats', () => {
        expect(parseList('226010, 226011\n226010  2260;')).toEqual(['226010', '226011', '2260']);
    });
    it('shows match · app · reachable in Indian grouping', () => {
        expect(countLine({ matching: 12400, withApp: 7900, reachable: 3100 }, 'PROMOTIONAL')).toBe('12,400 match · 7,900 have the app · 3,100 accept offers');
        expect(countLine({ matching: 5, withApp: 4, reachable: 4 }, 'SERVICE')).toBe('5 match · 4 have the app · 4 get updates');
    });
    it('asks for a typed confirm only above 1,000', () => {
        expect(needsTypedConfirm(1000)).toBe(false);
        expect(needsTypedConfirm(1001)).toBe(true);
    });
    it('describes filters in plain words, naming codes and camps', () => {
        const lines = describeAudience(
            { lifecycle: { stage: 'LAPSED', lapsedDays: 180 }, promo: { notUsedCodeIds: ['p1', 'gone'] }, source: { campIds: ['c1'], manager: true } },
            { promos: [{ id: 'p1', code: 'DIWALI', isActive: true }], camps: [{ id: 'c1', name: 'Aliganj camp', city: 'Lucknow', startDate: '' }] },
        );
        expect(lines).toEqual([
            'Patients',
            'Lapsed: no paid order or consult for 180+ days',
            'Has not used DIWALI, a removed code',
            'Came from: Aliganj camp or offline/manager order',
            'Leaves out people who paid in the last 7 days',
        ]);
    });
});

describe('format', () => {
    it('reads and writes datetime inputs as IST whatever the browser zone', () => {
        expect(toIstInput('2026-12-03T04:30:00.000Z')).toBe('2026-12-03T10:00');
        expect(fromIstInput('2026-12-03T10:00')).toBe('2026-12-03T04:30:00.000Z');
        expect(fromIstInput('')).toBeNull();
        expect(formatIst('2026-12-03T04:30:00.000Z')).toMatch(/3 Dec.*10:00.*IST/i);
    });
    it('cuts text with an ellipsis', () => {
        expect(cut('Short', 10)).toEqual({ shown: 'Short', cut: false });
        expect(cut('A much longer title here', 10)).toEqual({ shown: 'A much lo…', cut: true });
    });
    it('flags offer language in a service update', () => {
        expect(readsLikeOffer('Lab closed on 25 Dec', 'Home collection resumes on 26 Dec.')).toBe(false);
        expect(readsLikeOffer('Flat 20% off', '')).toBe(true);
        expect(readsLikeOffer('Update', 'Use code SAVE50')).toBe(true);
        expect(readsLikeOffer('Checkups at ₹999', '')).toBe(true);
    });
    it('checks expiry like the server', () => {
        const now = new Date('2026-12-03T00:00:00Z');
        expect(expiryProblem(new Date(now.getTime() + 10 * 60_000).toISOString(), now)).toMatch(/15 minutes/);
        expect(expiryProblem(new Date(now.getTime() + 29 * 86_400_000).toISOString(), now)).toMatch(/28 days/);
        expect(expiryProblem('2026-12-05T00:00:00Z', now, '2026-12-06T00:00:00Z')).toMatch(/before it is sent/);
        expect(expiryProblem('2026-12-05T00:00:00Z', now)).toBeNull();
    });
    it('labels links and open rates', () => {
        expect(linkLabel('wallet', { wallet: 'Wallet' })).toBe('Wallet');
        expect(linkLabel('packages/PKG1', { wallet: 'Wallet' })).toBe('Package PKG1');
        expect(linkLabel('tests/T1', {}, 'Thyroid profile')).toBe('Test: Thyroid profile');
        expect(openRate({ queued: 0, sent: 200, delivered: 190, opened: 15, failed: 0, skipped: 0, skipReasons: {} })).toBe('7.5%');
        expect(openRate({ queued: 0, sent: 0, delivered: 0, opened: 0, failed: 0, skipped: 0, skipReasons: {} })).toBe('—');
    });
});

describe('review fixes', () => {
    it('refuses fractions where the server wants whole numbers', () => {
        expect(audienceProblem({ walletMinRupees: 0.4 }, 'PROMOTIONAL')).toMatch(/whole number of rupees/);
        expect(audienceProblem({ app: { openedWithinDays: 2.5 } }, 'PROMOTIONAL')).toMatch(/whole numbers/);
        expect(audienceProblem({ lifecycle: { stage: 'NEW', newWithinDays: 30.5 } }, 'PROMOTIONAL')).toMatch(/whole numbers/);
        expect(audienceProblem({ walletMinRupees: 100 }, 'PROMOTIONAL')).toBeNull();
    });
});
