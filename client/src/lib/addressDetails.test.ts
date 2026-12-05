import { describe, expect, it } from 'vitest';
import { addressPayload, addressTitle, cityFromComponents, detailsError, EMPTY_DETAILS } from './addressDetails';

const c = (long_name: string, type: string) => ({ long_name, types: [type, 'political'] });

describe('address details on the website', () => {
    it('needs a house / flat and caps the lengths', () => {
        expect(detailsError(EMPTY_DETAILS)).toMatch(/house/);
        expect(detailsError({ ...EMPTY_DETAILS, house: '  ' })).toMatch(/house/);
        expect(detailsError({ ...EMPTY_DETAILS, house: 'Flat 302' })).toBeNull();
        expect(detailsError({ ...EMPTY_DETAILS, house: 'F', landmark: 'x'.repeat(121) })).toMatch(/Landmark/);
    });

    it('sends the trimmed parts with the pin, and blanks as null', () => {
        const spot = { formattedAddress: 'Sipri Bazar, Jhansi, Uttar Pradesh 284003, India', city: 'Jhansi', pincode: '284003', lat: 25.4, lng: 78.5 };
        expect(addressPayload({ house: ' Flat 302 ', street: ' ', landmark: 'Near City Mall', label: 'Home' }, spot)).toEqual({
            house: 'Flat 302', street: null, landmark: 'Near City Mall', label: 'Home',
            formattedAddress: spot.formattedAddress, city: 'Jhansi', pincode: '284003', lat: 25.4, long: 78.5,
        });
    });

    it('cuts a very long Google address to the 300 characters the server keeps', () => {
        const spot = { formattedAddress: 'x'.repeat(400), city: 'Jhansi', pincode: '284003', lat: '1', lng: '2' };
        expect(addressPayload({ ...EMPTY_DETAILS, house: 'H' }, spot).formattedAddress).toHaveLength(300);
    });

    it('titles a card by its label, else its city', () => {
        expect(addressTitle({ label: 'work', city: 'Jaipur' })).toBe('Work');
        expect(addressTitle({ label: null, city: 'Jaipur' })).toBe('Jaipur');
        expect(addressTitle({ city: 'Jaipur' })).toBe('Jaipur');
    });

    it('names the city like the server: never a "Division"', () => {
        expect(cityFromComponents([c('Jhansi', 'locality'), c('Jhansi Division', 'administrative_area_level_2')])).toBe('Jhansi');
        expect(cityFromComponents([c('Jhansi', 'administrative_area_level_3'), c('Jhansi Division', 'administrative_area_level_2')])).toBe('Jhansi');
        expect(cityFromComponents([c('Jhansi Division', 'administrative_area_level_2')])).toBe('Jhansi');
        expect(cityFromComponents([])).toBe('');
    });
});
