/** City rule: locality → postal_town → district (level 3) → level 2 without " Division". Shapes are real Google answers (2026-12-05). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cityFromComponents, lookupPincodeCity } from './geocoding';

const c = (long_name: string, ...types: string[]) => ({ long_name, types: [...types, 'political'] });
const UP = c('Uttar Pradesh', 'administrative_area_level_1');

describe('cityFromComponents', () => {
    it('takes the locality when Google has one', () => {
        expect(cityFromComponents([c('Jhansi', 'locality'), c('Jhansi', 'administrative_area_level_3'), c('Jhansi Division', 'administrative_area_level_2'), UP]))
            .toEqual({ city: 'Jhansi', district: 'Jhansi', state: 'Uttar Pradesh' });
    });
    it('falls back to postal_town before any district', () => {
        expect(cityFromComponents([c('Shimla', 'postal_town'), c('Shimla Division', 'administrative_area_level_2')]).city).toBe('Shimla');
    });
    it('uses the district (level 3), never the division, when there is no locality', () => {
        expect(cityFromComponents([c('Jhansi', 'administrative_area_level_4'), c('Jhansi', 'administrative_area_level_3'), c('Jhansi Division', 'administrative_area_level_2'), UP]))
            .toEqual({ city: 'Jhansi', district: 'Jhansi', state: 'Uttar Pradesh' });
    });
    it('drops a " Division" / " District" suffix when level 2 is all there is', () => {
        expect(cityFromComponents([c('Jhansi Division', 'administrative_area_level_2'), UP]).city).toBe('Jhansi');
        expect(cityFromComponents([c('Bahraich District', 'administrative_area_level_2'), UP]).city).toBe('Bahraich');
        expect(cityFromComponents([c('Bahraich', 'administrative_area_level_2'), UP]).city).toBe('Bahraich');
    });
    it('gives nulls for an empty answer', () => {
        expect(cityFromComponents([])).toEqual({ city: null, district: null, state: null });
    });
});

describe('lookupPincodeCity (campaign city filter)', () => {
    const KEY = process.env.GOOGLE_MAPS_API_KEY;
    beforeEach(() => { process.env.GOOGLE_MAPS_API_KEY = 'test-key'; });
    afterEach(() => { if (KEY === undefined) delete process.env.GOOGLE_MAPS_API_KEY; else process.env.GOOGLE_MAPS_API_KEY = KEY; });
    const answer = (data: unknown) => vi.fn().mockResolvedValue({ data }) as never;

    it('names a rural Jhansi pincode by its village locality and Jhansi district, never "Jhansi Division"', async () => {
        const get = answer({ status: 'OK', results: [{ address_components: [c('284128', 'postal_code'), c('Pahalguwan', 'locality'), c('Jhansi', 'administrative_area_level_3'), c('Jhansi Division', 'administrative_area_level_2'), UP] }] });
        expect(await lookupPincodeCity('284128', get)).toEqual({ city: 'Pahalguwan', district: 'Jhansi', state: 'Uttar Pradesh' });
    });
    it('uses the district when the pincode has no locality', async () => {
        const get = answer({ status: 'OK', results: [{ address_components: [c('Jhansi', 'administrative_area_level_3'), c('Jhansi Division', 'administrative_area_level_2'), UP] }] });
        expect(await lookupPincodeCity('284001', get)).toEqual({ city: 'Jhansi', district: 'Jhansi', state: 'Uttar Pradesh' });
    });
    it('keeps not-found and error apart', async () => {
        expect(await lookupPincodeCity('284001', answer({ status: 'ZERO_RESULTS' }))).toBeNull();
        expect(await lookupPincodeCity('284001', answer({ status: 'OVER_QUERY_LIMIT' }))).toBe('ERROR');
        expect(await lookupPincodeCity('28400', answer({ status: 'OK' }))).toBe('ERROR');
    });
});
