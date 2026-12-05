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
    it('takes the map area before the city, pincode or country, and nothing when it cannot tell', () => {
        expect(areaOf(formattedAddress, 'Jhansi', '284003')).toBe('Sipri Bazar');
        expect(areaOf('Block D, Sector 40, Gurugram, Haryana 122003, India', 'Gurugram', '122003')).toBe('Block D, Sector 40');
        expect(areaOf('Jhansi, Uttar Pradesh 284003, India', 'Jhansi', '284003')).toBeNull();
        expect(areaOf('Jhansi, Uttar Pradesh, India', 'Jhansi', null)).toBeNull();
        // City spelled differently: stops at the state + pincode part.
        expect(areaOf('Some Road, Jhansi Cantt, Uttar Pradesh 284001, India', 'Jhansi', '284001')).toBe('Some Road, Jhansi Cantt');
        expect(areaOf('7JVW+XX Jhansi, Uttar Pradesh, India', 'Jhansi', null)).toBeNull();
        expect(areaOf('C3R5+R7X, Block D, Gurugram, Haryana 122003, India', 'Gurugram', '122003')).toBe('Block D');
        expect(areaOf('Somewhere odd', 'Jhansi', '284003')).toBeNull();
        expect(areaOf(null, 'Jhansi', '284003')).toBeNull();
    });
    it('is "house, street, map area", saying each part once', () => {
        expect(composeLine1({ house: 'Flat 302', street: 'Shanti Apartments, MG Road', formattedAddress, city: 'Jhansi', pincode: '284003' }))
            .toBe('Flat 302, Shanti Apartments, MG Road, Sipri Bazar');
        expect(composeLine1({ house: 'Flat 302', street: '', formattedAddress, city: 'Jhansi', pincode: '284003' })).toBe('Flat 302, Sipri Bazar');
        expect(composeLine1({ house: 'Flat 302', street: 'Sipri Bazar', formattedAddress, city: 'Jhansi', pincode: '284003' })).toBe('Flat 302, Sipri Bazar');
        expect(composeLine1({ house: 'H-12', city: 'Jhansi' })).toBe('H-12');
        expect(composeLine1({ house: 'H-12, Sipri Bazar, Jhansi', formattedAddress, city: 'Jhansi', pincode: '284003' })).toBe('H-12, Sipri Bazar, Jhansi');
        expect(composeLine1({ house: ' ', street: null })).toBeNull();
    });
    it('keeps a typed street that is only part of a word in the house', () => {
        expect(composeLine1({ house: 'Rampur House, Flat 2', street: 'Rampur' })).toBe('Rampur House, Flat 2, Rampur');
        expect(composeLine1({ house: 'Flat 21', street: '1' })).toBe('Flat 21, 1');
    });
});
