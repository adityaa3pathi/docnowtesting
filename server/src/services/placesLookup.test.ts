import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LookupError, placeDetails, reverseGeocode, searchPlaces } from './placesLookup';

const KEY = 'test-key';
beforeEach(() => { process.env.GOOGLE_MAPS_API_KEY = KEY; });
afterEach(() => { delete process.env.GOOGLE_MAPS_API_KEY; });

const http = (impl: { get?: any; post?: any }) => ({ get: vi.fn(impl.get), post: vi.fn(impl.post) }) as any;
const comp = (long_name: string, ...types: string[]) => ({ long_name, types });

describe('searchPlaces', () => {
    it('asks Places (New) for India, with the session and a bias near the map, and maps suggestions', async () => {
        const h = http({
            post: async () => ({
                data: {
                    suggestions: [
                        { placePrediction: { placeId: 'p1', structuredFormat: { mainText: { text: 'Green Valley' }, secondaryText: { text: 'Sector 45, Gurugram' } } } },
                        { placePrediction: { placeId: 'p2', text: { text: 'Lajpat Nagar' } } },
                        { queryPrediction: { text: { text: 'ignored' } } },
                    ],
                },
            }),
        });
        const out = await searchPlaces('green valley', { sessionToken: 's-1', near: { latitude: 28.4, longitude: 77 } }, h);
        expect(out).toEqual([
            { placeId: 'p1', title: 'Green Valley', subtitle: 'Sector 45, Gurugram' },
            { placeId: 'p2', title: 'Lajpat Nagar', subtitle: '' },
        ]);
        const [url, body, cfg] = h.post.mock.calls[0];
        expect(url).toBe('https://places.googleapis.com/v1/places:autocomplete');
        expect(body).toMatchObject({ input: 'green valley', includedRegionCodes: ['in'], sessionToken: 's-1', locationBias: { circle: { center: { latitude: 28.4, longitude: 77 } } } });
        expect(cfg.headers['X-Goog-Api-Key']).toBe(KEY);
    });

    it('a Google failure is a 502 with a plain message', async () => {
        const h = http({ post: async () => { throw new Error('boom'); } });
        await expect(searchPlaces('abc', {}, h)).rejects.toMatchObject({ status: 502 });
    });

    it('without a server key it is a 503 and Google is not called', async () => {
        delete process.env.GOOGLE_MAPS_API_KEY;
        const h = http({ post: async () => ({ data: {} }) });
        await expect(searchPlaces('abc', {}, h)).rejects.toMatchObject({ status: 503 });
        expect(h.post).not.toHaveBeenCalled();
    });
});

describe('placeDetails', () => {
    it('returns the location, address, city and pincode of a picked place', async () => {
        const h = http({
            get: async () => ({
                data: {
                    location: { latitude: 28.44, longitude: 77.06 },
                    formattedAddress: 'Green Valley, Sector 45, Gurugram, Haryana 122003, India',
                    addressComponents: [
                        { longText: 'Gurugram', types: ['locality', 'political'] },
                        { longText: 'Haryana', types: ['administrative_area_level_1'] },
                        { longText: '122003', types: ['postal_code'] },
                    ],
                },
            }),
        });
        expect(await placeDetails('p1', 's-1', h)).toEqual({
            latitude: 28.44, longitude: 77.06, formattedAddress: 'Green Valley, Sector 45, Gurugram, Haryana 122003, India',
            city: 'Gurugram', pincode: '122003', state: 'Haryana',
        });
        const [url, cfg] = h.get.mock.calls[0];
        expect(url).toBe('https://places.googleapis.com/v1/places/p1');
        expect(cfg.headers['X-Goog-FieldMask']).toBe('location,formattedAddress,addressComponents');
        expect(cfg.params).toEqual({ sessionToken: 's-1' });
    });

    it('a place without a location is a 404', async () => {
        const h = http({ get: async () => ({ data: { formattedAddress: 'x' } }) });
        await expect(placeDetails('p1', undefined, h)).rejects.toBeInstanceOf(LookupError);
        await expect(placeDetails('p1', undefined, h)).rejects.toMatchObject({ status: 404 });
    });
});

describe('reverseGeocode', () => {
    it('names the point with the first result, city by the shared rule', async () => {
        const h = http({
            get: async () => ({
                data: {
                    status: 'OK',
                    results: [{ formatted_address: 'Block D, Sector 46, Gurugram, Haryana 122003, India', address_components: [comp('Gurugram', 'locality'), comp('Haryana', 'administrative_area_level_1'), comp('122003', 'postal_code')] }],
                },
            }),
        });
        expect(await reverseGeocode(28.44, 77.05, h)).toEqual({ formattedAddress: 'Block D, Sector 46, Gurugram, Haryana 122003, India', city: 'Gurugram', pincode: '122003', state: 'Haryana' });
        expect(h.get.mock.calls[0][1].params).toMatchObject({ latlng: '28.44,77.05', key: KEY });
    });

    it('takes the pincode from a later result when the first has none', async () => {
        const h = http({
            get: async () => ({
                data: {
                    status: 'OK',
                    results: [
                        { formatted_address: 'Unnamed Road, Gurugram', address_components: [comp('Gurugram', 'administrative_area_level_2')] },
                        { formatted_address: 'Gurugram 122003', address_components: [comp('122003', 'postal_code')] },
                    ],
                },
            }),
        });
        expect(await reverseGeocode(28.4, 77, h)).toMatchObject({ city: 'Gurugram', pincode: '122003' });
    });

    it('skips a plus-code result', async () => {
        const h = http({
            get: async () => ({
                data: {
                    status: 'OK',
                    results: [
                        { types: ['plus_code'], formatted_address: 'C3R5+R7X, Gurugram', address_components: [comp('C3R5+R7X', 'plus_code')] },
                        { types: ['street_address'], formatted_address: 'Block D, Sector 46, Gurugram 122003', address_components: [comp('Gurugram', 'locality'), comp('122003', 'postal_code')] },
                    ],
                },
            }),
        });
        expect(await reverseGeocode(28.4, 77, h)).toMatchObject({ formattedAddress: 'Block D, Sector 46, Gurugram 122003', pincode: '122003' });
    });

    it('drops a plus code at the start of the address text', async () => {
        const h = http({ get: async () => ({ data: { status: 'OK', results: [{ types: ['establishment'], formatted_address: 'C3R5+R7X, Block D, Sector 46, Gurugram', address_components: [] }] } }) });
        expect((await reverseGeocode(28.4, 77, h))?.formattedAddress).toBe('Block D, Sector 46, Gurugram');
    });

    it('nothing at the point is null; any other status is a 502', async () => {
        expect(await reverseGeocode(0, 0, http({ get: async () => ({ data: { status: 'ZERO_RESULTS' } }) }))).toBeNull();
        await expect(reverseGeocode(0, 0, http({ get: async () => ({ data: { status: 'REQUEST_DENIED' } }) }))).rejects.toMatchObject({ status: 502 });
    });
});
