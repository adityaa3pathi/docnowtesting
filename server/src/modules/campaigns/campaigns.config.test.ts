/** P14 quiet hours, IST days and the push-link allow-list. */
import { describe, expect, it } from 'vitest';
import { inQuietHours, istDayStart, linkSchema, quietHoursEnd } from './campaigns.config';
import { cityFromComponents } from '../../utils/geocoding';

const ist = (s: string) => new Date(`${s}+05:30`);
const Q = { quietStart: '21:00', quietEnd: '09:00' };

describe('quiet hours (IST, across midnight)', () => {
    it('is quiet from 21:00 to 08:59', () => {
        expect(inQuietHours(Q, ist('2026-12-03T20:59:00'))).toBe(false);
        expect(inQuietHours(Q, ist('2026-12-03T21:00:00'))).toBe(true);
        expect(inQuietHours(Q, ist('2026-12-04T02:00:00'))).toBe(true);
        expect(inQuietHours(Q, ist('2026-12-04T08:59:00'))).toBe(true);
        expect(inQuietHours(Q, ist('2026-12-04T09:00:00'))).toBe(false);
    });
    it('also works for a window inside one day, and none when start = end', () => {
        expect(inQuietHours({ quietStart: '13:00', quietEnd: '14:00' }, ist('2026-12-03T13:30:00'))).toBe(true);
        expect(inQuietHours({ quietStart: '13:00', quietEnd: '14:00' }, ist('2026-12-03T14:30:00'))).toBe(false);
        expect(inQuietHours({ quietStart: '09:00', quietEnd: '09:00' }, ist('2026-12-03T09:00:00'))).toBe(false);
    });
    it('says when a wait ends', () => {
        expect(quietHoursEnd(Q, ist('2026-12-03T22:17:30')).toISOString()).toBe(ist('2026-12-04T09:00:00').toISOString());
        const noon = ist('2026-12-03T12:00:00');
        expect(quietHoursEnd(Q, noon)).toBe(noon);
    });
});

describe('istDayStart', () => {
    it('starts the day at IST midnight', () => {
        expect(istDayStart(ist('2026-12-04T00:10:00')).toISOString()).toBe(ist('2026-12-04T00:00:00').toISOString());
        expect(istDayStart(ist('2026-12-03T23:59:00')).toISOString()).toBe(ist('2026-12-03T00:00:00').toISOString());
    });
});

describe('links', () => {
    it('allows only listed links and catalog codes', () => {
        for (const ok of ['home', 'tests', 'consult/now', 'wallet', 'offers', 'tests/HLTH_123', 'packages/pkg-9']) expect(linkSchema.safeParse(ok).success).toBe(true);
        for (const bad of ['https://evil.example', 'docnow://home', 'records/prescription/1', 'tests/../x', 'tests/']) expect(linkSchema.safeParse(bad).success).toBe(false);
    });
});

describe('pincode city rule (same as the web LocationPicker)', () => {
    const c = (long_name: string, ...types: string[]) => ({ long_name, types });
    it('takes locality, else the district', () => {
        expect(cityFromComponents([c('Gurugram', 'locality'), c('Gurgaon', 'administrative_area_level_2'), c('Haryana', 'administrative_area_level_1')]))
            .toEqual({ city: 'Gurugram', district: 'Gurgaon', state: 'Haryana' });
        expect(cityFromComponents([c('Bahraich', 'administrative_area_level_2'), c('Uttar Pradesh', 'administrative_area_level_1')]))
            .toEqual({ city: 'Bahraich', district: 'Bahraich', state: 'Uttar Pradesh' });
    });
});
