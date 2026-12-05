import axios from 'axios';

interface Geodata {
    lat: string;
    long: string;
    city: string;
}

/**
 * Fetches latitude, longitude, and city name for an Indian pincode using Google Maps Geocoding API.
 * More precise than Zippopotam but requires API key with billing enabled.
 */
export async function getGeodataFromPincode(pincode: string): Promise<Geodata | null> {
    try {
        const apiKey = process.env.GOOGLE_MAPS_API_KEY;

        if (!apiKey) {
            console.error('GOOGLE_MAPS_API_KEY is not set in environment variables');
            return null;
        }

        // Google Maps Geocoding API endpoint
        const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${pincode},India&key=${apiKey}`;
        const response = await axios.get(url);

        if (response.data.status === 'OK' && response.data.results && response.data.results.length > 0) {
            const result = response.data.results[0];
            const location = result.geometry.location;

            // Extract city from address components
            const addressComponents = result.address_components || [];

            let city = cityFromComponents(addressComponents).city ?? '';

            // Fallback to formatted_address if no city found
            if (!city && result.formatted_address) {
                const parts = result.formatted_address.split(',');
                city = parts[1]?.trim() || parts[0]?.trim() || 'Unknown';
            }

            return {
                lat: location.lat.toString(),
                long: location.lng.toString(),
                city: city
            };
        }

        console.error('Google Maps API returned no results for pincode:', pincode);
        return null;
    } catch (error) {
        console.error('Geocoding Error:', error);
        return null;
    }
}

/**
 * Fetches latitude, longitude, and city name using a full address string.
 * More precise than pincode-only geocoding because Google can match the actual street/locality.
 */
export async function getGeodataFromAddress(fullAddress: string): Promise<Geodata | null> {
    try {
        const apiKey = process.env.GOOGLE_MAPS_API_KEY;
        if (!apiKey) {
            console.error('GOOGLE_MAPS_API_KEY is not set in environment variables');
            return null;
        }

        const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(fullAddress + ', India')}&key=${apiKey}`;
        const response = await axios.get(url);

        if (response.data.status === 'OK' && response.data.results && response.data.results.length > 0) {
            const result = response.data.results[0];
            const location = result.geometry.location;

            const addressComponents = result.address_components || [];
            let city = cityFromComponents(addressComponents).city ?? '';

            if (!city && result.formatted_address) {
                const parts = result.formatted_address.split(',');
                city = parts[1]?.trim() || parts[0]?.trim() || 'Unknown';
            }

            return {
                lat: location.lat.toString(),
                long: location.lng.toString(),
                city: city
            };
        }

        console.error('Google Maps API returned no results for address:', fullAddress);
        return null;
    } catch (error) {
        console.error('Address Geocoding Error:', error);
        return null;
    }
}

export type PincodeCityResult = { city: string | null; district: string | null; state: string | null } | null;

type GoogleComponent = { long_name: string; types: string[] };

/** Google's level 2 in India is often a revenue division ("Jhansi Division"); drop that suffix. */
const withoutDivision = (name: string | null) => name?.replace(/\s+(Division|District)$/i, '').trim() || null;

/**
 * City rule shared with the web's LocationPicker and the app's pin names: `locality`, else `postal_town`,
 * else the district (`administrative_area_level_3`), else `administrative_area_level_2`. Google files
 * Indian divisions ("Jhansi Division") under level 2 and districts ("Jhansi") under level 3, so level 2
 * is the last resort and loses a " Division" / " District" suffix.
 */
export function cityFromComponents(components: GoogleComponent[]): { city: string | null; district: string | null; state: string | null } {
    const of = (type: string) => components.find((c) => c.types.includes(type))?.long_name ?? null;
    const district = withoutDivision(of('administrative_area_level_3') ?? of('administrative_area_level_2'));
    return { city: of('locality') ?? of('postal_town') ?? district, district, state: of('administrative_area_level_1') };
}

/**
 * P14 campaign city filter: city, district and state of an Indian pincode. `null` when Google has no
 * match (cached as not found), 'ERROR' when the call failed or no key is set (tried again later).
 */
export async function lookupPincodeCity(pincode: string, get: typeof axios.get = axios.get): Promise<PincodeCityResult | 'ERROR'> {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey || !/^\d{6}$/.test(pincode)) return 'ERROR';
    try {
        const { data } = await get('https://maps.googleapis.com/maps/api/geocode/json', {
            params: { components: `postal_code:${pincode}|country:IN`, key: apiKey },
            timeout: 10_000,
        });
        if (data?.status === 'ZERO_RESULTS') return null;
        if (data?.status !== 'OK' || !data.results?.length) return 'ERROR';
        return cityFromComponents(data.results[0].address_components ?? []);
    } catch {
        return 'ERROR';
    }
}
