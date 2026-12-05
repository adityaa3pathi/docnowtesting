import { describe, expect, it } from 'vitest';
import { addressDetailsSchema, areaOf, composeLine1, normaliseLabel } from './addressDetails';

describe('labels', () => {
    it('accepts Home / Work / Other in any case and clears with null or ""', () => {
        expect(normaliseLabel(' home ')).toBe('Home');
        expect(normaliseLabel('WORK')).toBe('Work');
        expect(normaliseLabel('other')).toBe('Other');
        expect(normaliseLabel(null)).toBeNull();
        expect(normaliseLabel('')).toBeNull();
        expect(normaliseLabel(undefined)).toBeUndefined();
    });
    it('refuses any other label', () => {
        for (const label of ['Mom', 'Office', 3, {}]) expect(addressDetailsSchema.safeParse({ label }).success).toBe(false);
        expect(addressDetailsSchema.parse({ label: 'work' }).label).toBe('Work');
    });
});

describe('detail text', () => {
    it('trims, turns blanks into null and leaves missing fields undefined', () => {
        expect(addressDetailsSchema.parse({ house: ' Flat 302 ', street: '  ', landmark: null }))
            .toEqual({ label: undefined, house: 'Flat 302', street: null, landmark: null, formattedAddress: undefined });
    });
    it('caps lengths', () => {
        expect(addressDetailsSchema.safeParse({ house: 'x'.repeat(121) }).success).toBe(false);
        expect(addressDetailsSchema.safeParse({ formattedAddress: 'x'.repeat(301) }).success).toBe(false);
        expect(addressDetailsSchema.safeParse({ house: 42 }).success).toBe(false);
    });
});

describe('line1 for older readers', () => {
    const formattedAddress = 'Sipri Bazar, Jhansi, Uttar Pradesh 284003, India';
    it('takes the map area before the city', () => {
        expect(areaOf(formattedAddress, 'Jhansi', '284003')).toBe('Sipri Bazar');
        expect(areaOf('Block D, Sector 40, Gurugram, Haryana 122003, India', 'Gurugram', '122003')).toBe('Block D, Sector 40');
        expect(areaOf('Jhansi, Uttar Pradesh 284003, India', 'Jhansi', '284003')).toBeNull();
        expect(areaOf('Some Road, Uttar Pradesh 284003, India', 'Jhansi', '284003')).toBe('Some Road');
        expect(areaOf(null, 'Jhansi', '284003')).toBeNull();
    });
    it('is "house, street", else "house, map area"', () => {
        expect(composeLine1({ house: 'Flat 302', street: 'Shanti Apartments, MG Road', formattedAddress, city: 'Jhansi', pincode: '284003' }))
            .toBe('Flat 302, Shanti Apartments, MG Road');
        expect(composeLine1({ house: 'Flat 302', street: '', formattedAddress, city: 'Jhansi', pincode: '284003' })).toBe('Flat 302, Sipri Bazar');
        expect(composeLine1({ house: 'H-12', city: 'Jhansi' })).toBe('H-12');
        expect(composeLine1({ house: 'Sipri Bazar', formattedAddress, city: 'Jhansi', pincode: '284003' })).toBe('Sipri Bazar');
        expect(composeLine1({ house: ' ', street: null })).toBeNull();
        expect(composeLine1({ house: 'H-12, Sipri Bazar, Jhansi', formattedAddress, city: 'Jhansi', pincode: '284003' })).toBe('H-12, Sipri Bazar, Jhansi');
    });
});
