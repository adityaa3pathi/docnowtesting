/**
 * Address lookup for the mobile app, which can't call Google's web services itself (its Maps key is
 * restricted to the Android Maps SDK). Mirrors the website's LocationPicker: search places as the
 * person types, open a picked place, and name a pinned point. City follows `cityFromComponents`.
 */
import axios from 'axios';

import { cityFromComponents } from '../utils/geocoding';

export type PlaceSuggestion = { placeId: string; title: string; subtitle: string };
export type PlaceDetails = { latitude: number; longitude: number; formattedAddress: string; city: string | null; pincode: string | null; state: string | null };
export type NamedPoint = Omit<PlaceDetails, 'latitude' | 'longitude'>;

export class LookupError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

type Http = Pick<typeof axios, 'get' | 'post'>;
type GoogleComponent = { long_name: string; types: string[] };

const TIMEOUT = 8_000;
const key = () => {
    const k = process.env.GOOGLE_MAPS_API_KEY;
    if (!k) throw new LookupError(503, 'Address lookup is not available right now');
    return k;
};
const pincodeOf = (components: GoogleComponent[]) => components.find((c) => c.types.includes('postal_code'))?.long_name ?? null;

/** Places API (New) components use longText/types; the Geocoding API uses long_name/types. */
const fromNew = (components: { longText?: string; types?: string[] }[] = []): GoogleComponent[] =>
    components.map((c) => ({ long_name: c.longText ?? '', types: c.types ?? [] }));

/** "C3R5+R7X, Block D, ..." → "Block D, ...": Google leads with an Open Location Code where no street is known. */
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\s*,\s*/i;

function named(formattedAddress: string, components: GoogleComponent[]): NamedPoint {
    const { city, state } = cityFromComponents(components);
    return { formattedAddress: formattedAddress.replace(PLUS_CODE, ''), city, pincode: pincodeOf(components), state };
}

/** Suggestions in India for what the person typed, biased to where the map is when given. */
export async function searchPlaces(
    input: string,
    opts: { sessionToken?: string; near?: { latitude: number; longitude: number } } = {},
    http: Http = axios,
): Promise<PlaceSuggestion[]> {
    const body: Record<string, unknown> = { input, includedRegionCodes: ['in'], languageCode: 'en' };
    if (opts.sessionToken) body.sessionToken = opts.sessionToken;
    if (opts.near) body.locationBias = { circle: { center: opts.near, radius: 50_000 } };
    try {
        const { data } = await http.post('https://places.googleapis.com/v1/places:autocomplete', body, {
            headers: { 'X-Goog-Api-Key': key(), 'Content-Type': 'application/json' },
            timeout: TIMEOUT,
        });
        return (data?.suggestions ?? [])
            .map((s: { placePrediction?: { placeId?: string; structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } }; text?: { text?: string } } }) => s.placePrediction)
            .filter((p: unknown): p is NonNullable<typeof p> => !!p)
            .filter((p: { placeId?: string }) => !!p.placeId)
            .map((p: { placeId: string; structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } }; text?: { text?: string } }) => ({
                placeId: p.placeId,
                title: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
                subtitle: p.structuredFormat?.secondaryText?.text ?? '',
            }));
    } catch (e) {
        if (e instanceof LookupError) throw e;
        throw new LookupError(502, 'Could not search addresses. Try again.');
    }
}

/** A picked suggestion: where it is and its address parts. */
export async function placeDetails(placeId: string, sessionToken?: string, http: Http = axios): Promise<PlaceDetails> {
    try {
        const { data } = await http.get(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
            headers: { 'X-Goog-Api-Key': key(), 'X-Goog-FieldMask': 'location,formattedAddress,addressComponents' },
            params: sessionToken ? { sessionToken } : undefined,
            timeout: TIMEOUT,
        });
        const lat = data?.location?.latitude, lng = data?.location?.longitude;
        if (typeof lat !== 'number' || typeof lng !== 'number') throw new LookupError(404, 'That place has no location');
        return { latitude: lat, longitude: lng, ...named(data.formattedAddress ?? '', fromNew(data.addressComponents)) };
    } catch (e) {
        if (e instanceof LookupError) throw e;
        if (axios.isAxiosError(e) && e.response?.status === 404) throw new LookupError(404, 'That place was not found');
        throw new LookupError(502, 'Could not open that place. Try again.');
    }
}

/** Names a pinned point. Null when Google has nothing there (the person types the pincode). */
export async function reverseGeocode(latitude: number, longitude: number, http: Http = axios): Promise<NamedPoint | null> {
    try {
        const { data } = await http.get('https://maps.googleapis.com/maps/api/geocode/json', {
            params: { latlng: `${latitude},${longitude}`, key: key(), language: 'en' },
            timeout: TIMEOUT,
        });
        if (data?.status === 'ZERO_RESULTS') return null;
        if (data?.status !== 'OK' || !data.results?.length) throw new LookupError(502, 'Could not name this spot');
        // The first result is the most precise; a bare plus code ("C3R5+R7X, ...") means nothing to a
        // person, so skip those. Take its pincode, or the first result that has one.
        const first = data.results.find((r: { types?: string[] }) => !r.types?.includes('plus_code')) ?? data.results[0];
        const point = named(first.formatted_address ?? '', first.address_components ?? []);
        if (!point.pincode) {
            const withPin = data.results.find((r: { address_components?: GoogleComponent[] }) => pincodeOf(r.address_components ?? []));
            if (withPin) point.pincode = pincodeOf(withPin.address_components);
        }
        return point;
    } catch (e) {
        if (e instanceof LookupError) throw e;
        throw new LookupError(502, 'Could not name this spot');
    }
}
