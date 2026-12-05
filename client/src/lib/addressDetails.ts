/**
 * Address details on the website: Home / Work / Other label, house, building/street, landmark and the
 * map's formatted address. The server builds `line1` (what older screens show) from house + street, so
 * the website sends the parts. Same rules as server/src/utils/addressDetails.ts and the app.
 */
export const ADDRESS_LABELS = ['Home', 'Work', 'Other'] as const;
export type AddressLabel = (typeof ADDRESS_LABELS)[number];

export interface AddressDetailsForm {
    house: string;
    street: string;
    landmark: string;
    label: AddressLabel | null;
}

export const EMPTY_DETAILS: AddressDetailsForm = { house: '', street: '', landmark: '', label: null };

/** What the server needs to know about where the pin is. */
export interface PickedSpot {
    formattedAddress: string;
    city: string;
    pincode: string;
    lat: number | string;
    lng: number | string;
}

/** The first problem with the form, or null when it can be saved. */
export function detailsError(form: AddressDetailsForm): string | null {
    if (!form.house.trim()) return 'Add your house / flat number';
    if (form.house.trim().length > 120) return 'House / flat is too long';
    if (form.street.trim().length > 200) return 'Building / street is too long';
    if (form.landmark.trim().length > 120) return 'Landmark is too long';
    return null;
}

export function addressPayload(form: AddressDetailsForm, spot: PickedSpot) {
    return {
        house: form.house.trim(),
        street: form.street.trim() || null,
        landmark: form.landmark.trim() || null,
        label: form.label,
        // The server keeps at most 300 characters of Google's address.
        formattedAddress: spot.formattedAddress?.trim().slice(0, 300) || null,
        city: spot.city,
        pincode: spot.pincode,
        lat: spot.lat,
        long: spot.lng,
    };
}

/** "Home", "Work", "Other" when the address has a label, else the city. */
export function addressTitle(address: { label?: string | null; city: string }): string {
    const label = ADDRESS_LABELS.find((l) => l.toLowerCase() === address.label?.trim().toLowerCase());
    return label ?? address.city;
}

type Component = { long_name: string; types: string[] };
const withoutDivision = (name: string | null) => name?.replace(/\s+(Division|District)$/i, '').trim() || null;

/**
 * City of a map pin: locality, else postal_town, else the district (level 3), else level 2 without
 * " Division" (Google files "Jhansi Division" under level 2). Same rule as the server's cityFromComponents.
 */
export function cityFromComponents(components: Component[] = []): string {
    const of = (type: string) => components.find((c) => c.types.includes(type))?.long_name || null;
    return of('locality') ?? of('postal_town') ?? withoutDivision(of('administrative_area_level_3') ?? of('administrative_area_level_2')) ?? '';
}
