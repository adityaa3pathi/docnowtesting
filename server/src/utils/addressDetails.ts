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

/** "C3R5+R7X, Block D" / "C3R5+R7X Jhansi": an Open Location Code where Google knows no street. */
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b\s*,?\s*/i;

/**
 * The part of Google's formatted address before the city: "Sipri Bazar, Jhansi, Uttar Pradesh 284003,
 * India" → "Sipri Bazar". Stops at the city, the part holding the pincode or the country, whichever
 * comes first; null when none of them is there (the shape is unknown, so nothing is guessed).
 */
export function areaOf(formattedAddress: string | null | undefined, city?: string | null, pincode?: string | null): string | null {
    if (!formattedAddress) return null;
    const parts = formattedAddress.replace(PLUS_CODE, '').split(',').map((p) => p.trim()).filter(Boolean);
    const end = parts.findIndex((p) => (city && same(p, city)) || (pincode && p.includes(pincode)) || same(p, 'India'));
    if (end < 0) return null;
    return parts.slice(0, end).join(', ') || null;
}

/**
 * line1 for older readers and the lab partner: "house, building/street, map area". A comma part
 * already said (an older row's whole line1 in house, a street that names the area) is not repeated.
 */
export function composeLine1(d: { house?: string | null; street?: string | null; formattedAddress?: string | null; city?: string | null; pincode?: string | null }): string | null {
    const out: string[] = [];
    const add = (text: string | null | undefined, split: boolean) => {
        const pieces = split ? (text ?? '').split(',') : [text ?? ''];
        for (const raw of pieces) {
            const piece = raw.trim();
            if (piece && !out.some((p) => p.split(',').some((q) => same(q, piece)))) out.push(piece);
        }
    };
    add(d.house, false);
    add(d.street, false);
    add(areaOf(d.formattedAddress, d.city, d.pincode), true);
    return out.join(', ') || null;
}
