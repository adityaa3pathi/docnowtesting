/**
 * Address S3 details: label (Home / Work / Other), house, street, landmark and the map's formatted
 * address. All optional in the database. `line1` stays required and filled, because older readers
 * (website lists, manager orders, thank-you page, Booking.addressLine, the Healthians payload) show it.
 *
 * The same `composeLine1` rule lives in the app (docnow-mobile src/lib/location/address-details.ts)
 * and the website (client/src/lib/addressDetails.ts): keep them in step.
 */
import { z } from 'zod';

export const ADDRESS_LABELS = ['Home', 'Work', 'Other'] as const;
export type AddressLabel = (typeof ADDRESS_LABELS)[number];

/** "home", " HOME " → "Home"; anything else is not a label. */
export function normaliseLabel(raw: unknown): AddressLabel | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw === '') return null;
    if (typeof raw !== 'string') return undefined;
    const t = raw.trim().toLowerCase();
    return ADDRESS_LABELS.find((l) => l.toLowerCase() === t);
}

/** Optional trimmed text: '' and whitespace become null (clears the field); undefined leaves it alone. */
const text = (max: number) =>
    z.union([z.string(), z.null()]).optional()
        .transform((v) => (v == null ? v : v.trim() || null))
        .refine((v) => v == null || v.length <= max, `Must be at most ${max} characters`);

export const addressDetailsSchema = z.object({
    label: z.unknown().optional().transform((v, ctx) => {
        const label = normaliseLabel(v);
        if (v !== undefined && label === undefined) {
            ctx.addIssue({ code: 'custom', message: 'label must be Home, Work or Other' });
            return z.NEVER;
        }
        return label;
    }),
    house: text(120),
    street: text(200),
    landmark: text(120),
    formattedAddress: text(300),
});
export type AddressDetails = z.output<typeof addressDetailsSchema>;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The part of Google's formatted address before the city: "Sipri Bazar, Jhansi, Uttar Pradesh 284003,
 * India" → "Sipri Bazar". Drops the country, any part holding the pincode, and the city itself.
 */
export function areaOf(formattedAddress: string | null | undefined, city?: string | null, pincode?: string | null): string | null {
    if (!formattedAddress) return null;
    const parts = formattedAddress.split(',').map((p) => p.trim()).filter(Boolean);
    const cityAt = city ? parts.findIndex((p) => same(p, city)) : -1;
    const kept = (cityAt > 0 ? parts.slice(0, cityAt) : parts).filter((p) =>
        !same(p, 'India') && !(pincode && p.includes(pincode)) && !(city && same(p, city)));
    return kept.join(', ') || null;
}

/**
 * line1 for older readers: "house, building/street"; without a street, the map's area stands in.
 * Null when there is no house and nothing else to say (the caller keeps the line1 it was given).
 */
export function composeLine1(d: { house?: string | null; street?: string | null; formattedAddress?: string | null; city?: string | null; pincode?: string | null }): string | null {
    const house = d.house?.trim() || null;
    const street = d.street?.trim() || areaOf(d.formattedAddress, d.city, d.pincode);
    const parts = [house, street].filter((p): p is string => !!p);
    // An older row's whole line1 sits in house; don't repeat an area it already names.
    if (parts.length === 2 && parts[0].toLowerCase().includes(parts[1].toLowerCase())) parts.pop();
    return parts.join(', ') || null;
}
