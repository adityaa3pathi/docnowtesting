/** P14 audience rules that need no database: health-data boundary, validation, versions. */
import { describe, expect, it } from 'vitest';
import { audienceSchema, countSql, mobile10, recipientsSql, validateAudience, versionCode } from './campaigns.audience';

const NOW = new Date('2026-12-03T06:30:00Z');
const full = audienceSchema.parse({
    lifecycle: { stage: 'LAPSED', lapsedDays: 180 },
    service: ['LAB_ONLY', 'BOTH'],
    checkupDue: true,
    abandonedCart: true,
    walletMinRupees: 100,
    promo: { used: 'ANY', notUsedCodeIds: ['5b6f4c1e-1111-4a5b-9c9d-000000000001'] },
    referral: 'HAS',
    family: 'SIXTY_PLUS',
    ageBands: ['45-59', '60+'],
    genders: ['FEMALE'],
    cities: ['Lucknow', 'Kanpur'],
    pincodes: ['226010', '2080'],
    source: { camp: true, manager: true, referral: true },
    app: { platforms: ['android'], minVersion: '1.2.0', openedWithinDays: 30 },
    signedUp: { from: '2026-01-01', to: '2026-06-30' },
    mobiles: ['9876543210', '+919812345678'],
});

/** Every table the SQL names after FROM or JOIN. */
function tables(sql: string): string[] {
    return [...new Set([...sql.matchAll(/\b(?:FROM|JOIN)\s+"([A-Za-z]+)"/g)].map((m) => m[1]))].sort();
}

describe('the health-data boundary', () => {
    it('reads only the facts, push token and preference tables, with every filter on', () => {
        for (const kind of ['PROMOTIONAL', 'SERVICE'] as const) {
            const a = kind === 'SERVICE' ? { ...full, ageBands: undefined, genders: undefined } : full;
            for (const q of [countSql({ kind, audience: a, minAppCode: 1_001_000, now: NOW }), recipientsSql({ kind, audience: a, minAppCode: 1_001_000, now: NOW })]) {
                expect(tables(q.sql)).toEqual(['NotificationPreference', 'PushToken', 'UserMarketingFacts']);
                expect(q.sql).not.toMatch(/Report|Prescription|Consultation|Vital|Booking|CatalogItem|Patient|Allerg|Period/);
            }
        }
    });

    it('has no filter for tests, categories, specialties or results', () => {
        const keys = Object.keys(audienceSchema.shape);
        for (const banned of ['test', 'testCode', 'category', 'specialty', 'doctor', 'report', 'diagnosis', 'medicine', 'condition']) {
            expect(keys).not.toContain(banned);
        }
        expect(audienceSchema.safeParse({ testCodes: ['THYROID'] }).success).toBe(false);
    });
});

describe('audience validation', () => {
    const v = (kind: 'PROMOTIONAL' | 'SERVICE', a: object) => () => validateAudience(kind, audienceSchema.parse(a));
    it('lets doctors get service updates only', () => {
        expect(v('PROMOTIONAL', { role: 'DOCTORS' })).toThrow(/service updates only/);
        expect(v('SERVICE', { role: 'DOCTORS' })).not.toThrow();
    });
    it('keeps age and gender for offers', () => {
        expect(v('SERVICE', { genders: ['FEMALE'] })).toThrow(/offers only/);
        expect(v('PROMOTIONAL', { genders: ['FEMALE'] })).not.toThrow();
    });
    it('needs the numbers a lifecycle stage depends on', () => {
        expect(v('PROMOTIONAL', { lifecycle: { stage: 'NEW' } })).toThrow(/how recently/);
        expect(v('PROMOTIONAL', { lifecycle: { stage: 'LAPSED' } })).toThrow(/90, 180 or 365/);
        expect(v('PROMOTIONAL', { lifecycle: { stage: 'NEW', newWithinDays: 30, newAfterDays: 30 } })).toThrow();
        expect(v('PROMOTIONAL', { lifecycle: { stage: 'NEW', newWithinDays: 30, newAfterDays: 3 } })).not.toThrow();
    });
    it('rejects empty groups, bad pincodes, too many mobiles and unknown keys', () => {
        expect(v('PROMOTIONAL', { promo: {} })).toThrow(/promo/);
        expect(v('PROMOTIONAL', { source: {} })).toThrow(/came from/);
        expect(audienceSchema.safeParse({ pincodes: ['22601A'] }).success).toBe(false);
        expect(audienceSchema.safeParse({ mobiles: Array.from({ length: 1001 }, (_, i) => `98765${String(i).padStart(5, '0')}`) }).success).toBe(false);
        expect(audienceSchema.safeParse({ sql: 'DROP' }).success).toBe(false);
    });
    it('leaves out recent payers by default', () => {
        expect(audienceSchema.parse({}).excludeRecentPayers).toBe(true);
    });
});

describe('versionCode', () => {
    it('orders versions as numbers', () => {
        expect(versionCode('1.6.0')).toBe(1_006_000);
        expect(versionCode('1.10.2')! > versionCode('1.9.9')!).toBe(true);
        expect(versionCode(null)).toBeNull();
        expect(versionCode('abc')).toBeNull();
    });
});

describe('mobile10', () => {
    it('drops a country code only when ten digits follow', () => {
        expect(mobile10('+919812345678')).toBe('9812345678');
        expect(mobile10('919812345678')).toBe('9812345678');
        expect(mobile10('9123456789')).toBe('9123456789');
        expect(mobile10('9876543210')).toBe('9876543210');
    });
});
