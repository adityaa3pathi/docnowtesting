/**
 * P14 audience builder logic: presets, cleaning the builder state into what the server accepts,
 * the same kind-dependent rules the server checks, and plain-language summaries.
 *
 * Health-data rule (roadmap P14, rule 2): there is no filter on what anyone tested for, reports,
 * prescriptions or specialty. The server enforces it; this file only offers what the server offers.
 */
import type { Audience, AudienceCount, CampaignKind, CampaignOptions } from './types';

export const LIFECYCLE_LABEL = {
    NEW: 'New, not ordered yet',
    NEVER: 'Never ordered',
    ONE: 'One lab order',
    REPEAT: 'Repeat (2+ lab orders)',
    LAPSED: 'Lapsed',
} as const;

export const SERVICE_LABEL = { LAB_ONLY: 'Lab only', CONSULT_ONLY: 'Consult only', BOTH: 'Both', NEITHER: 'Neither' } as const;
export const GENDER_LABEL = { MALE: 'Men', FEMALE: 'Women', OTHER: 'Other' } as const;

export type Preset = { id: string; label: string; audience: Audience; note?: string };

/** Roadmap P14 "Presets in the composer": filters pre-filled, all editable. */
export const PRESETS: Preset[] = [
    { id: 'first-order', label: 'First-order offer', audience: { lifecycle: { stage: 'NEW', newWithinDays: 30, newAfterDays: 3 } } },
    { id: 'cart', label: 'Abandoned cart', audience: { abandonedCart: true } },
    { id: 'win-back', label: 'Win-back 180 days', audience: { lifecycle: { stage: 'LAPSED', lapsedDays: 180 } } },
    { id: 'checkup', label: 'Yearly checkup due', audience: { checkupDue: true } },
    { id: 'wallet', label: 'Wallet balance ≥ ₹100', audience: { walletMinRupees: 100 } },
    { id: 'cross-sell', label: 'Lab → consult cross-sell', audience: { service: ['LAB_ONLY'] } },
    { id: 'parents', label: 'Parents 60+ package', audience: { family: 'SIXTY_PLUS' } },
    { id: 'city-launch', label: 'New city launch', audience: {}, note: 'Add the pincodes of the new city under Where.' },
];

const PINCODE = /^\d{2,6}$/;
const MOBILE = /^(\+?91)?[6-9]\d{9}$/;

/** Splits a pasted list on commas, spaces and new lines. */
export function parseList(text: string): string[] {
    return [...new Set(text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
}

export function badPincodes(list: string[]) {
    return list.filter((p) => !PINCODE.test(p));
}
export function badMobiles(list: string[]) {
    return list.filter((m) => !MOBILE.test(m));
}

const nonEmpty = <T>(a: T[] | undefined) => (a && a.length ? a : undefined);
function compact<T extends object>(o: T | undefined): T | undefined {
    if (!o) return undefined;
    const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== false && !(Array.isArray(v) && !v.length) && !(typeof v === 'number' && Number.isNaN(v))));
    return Object.keys(out).length ? (out as T) : undefined;
}

/**
 * The builder state as the server wants it: no empty groups, no fields that don't apply to the
 * stage, and the age/gender filters dropped for service updates (they are for offers only).
 */
export function cleanAudience(a: Audience, kind: CampaignKind): Audience {
    const l = a.lifecycle;
    const lifecycle = l && {
        stage: l.stage,
        ...(l.stage === 'NEW' ? { newWithinDays: l.newWithinDays, newAfterDays: l.newAfterDays || undefined } : {}),
        ...(l.stage === 'LAPSED' ? { lapsedDays: l.lapsedDays } : {}),
    };
    const out: Audience = {
        role: kind === 'SERVICE' && a.role === 'DOCTORS' ? 'DOCTORS' : 'PATIENTS',
        lifecycle: lifecycle ? (compact(lifecycle) as Audience['lifecycle']) : undefined,
        service: nonEmpty(a.service),
        checkupDue: a.checkupDue || undefined,
        abandonedCart: a.abandonedCart || undefined,
        walletMinRupees: a.walletMinRupees || undefined,
        promo: compact({ used: a.promo?.used, notUsedCodeIds: nonEmpty(a.promo?.notUsedCodeIds) }),
        referral: a.referral,
        family: a.family,
        ageBands: kind === 'PROMOTIONAL' ? nonEmpty(a.ageBands) : undefined,
        genders: kind === 'PROMOTIONAL' ? nonEmpty(a.genders) : undefined,
        cities: nonEmpty(a.cities),
        pincodes: nonEmpty(a.pincodes),
        source: compact({ camp: a.source?.camp, campIds: nonEmpty(a.source?.campIds), manager: a.source?.manager, referral: a.source?.referral }),
        app: compact({ platforms: nonEmpty(a.app?.platforms), minVersion: a.app?.minVersion?.trim() || undefined, openedWithinDays: a.app?.openedWithinDays || undefined }),
        signedUp: compact({ from: a.signedUp?.from || undefined, to: a.signedUp?.to || undefined }),
        mobiles: nonEmpty(a.mobiles),
        excludeRecentPayers: a.excludeRecentPayers !== false,
    };
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Audience;
}

/**
 * What would stop the server accepting this audience, in the server's own words, or null.
 * Checked in the browser too so the count and Save show the reason before a round trip.
 */
export function audienceProblem(a: Audience, kind: CampaignKind): string | null {
    if (a.role === 'DOCTORS' && kind !== 'SERVICE') return 'Doctors can get service updates only, not offers';
    const l = a.lifecycle;
    if (l?.stage === 'NEW' && !l.newWithinDays) return 'Say how recently new people signed up';
    if (l?.stage === 'LAPSED' && !l.lapsedDays) return 'Pick 90, 180 or 365 days for lapsed';
    if (l?.stage === 'NEW' && l.newAfterDays !== undefined && l.newWithinDays !== undefined && l.newAfterDays >= l.newWithinDays) {
        return '"Signed up at least" must be fewer days than "within"';
    }
    const whole = (v: number | undefined, min: number) => v === undefined || (Number.isInteger(v) && v >= min);
    if (!whole(a.walletMinRupees, 1)) return 'Wallet balance must be a whole number of rupees, at least ₹1';
    if (!whole(l?.newWithinDays, 1) || !whole(l?.newAfterDays, 0) || !whole(a.app?.openedWithinDays, 1)) return 'Days must be whole numbers';
    if (a.pincodes && badPincodes(a.pincodes).length) return `Not a pincode: ${badPincodes(a.pincodes).slice(0, 3).join(', ')}`;
    if (a.pincodes && a.pincodes.length > 500) return 'At most 500 pincodes';
    if (a.mobiles && badMobiles(a.mobiles).length) return `Not a mobile number: ${badMobiles(a.mobiles).slice(0, 3).join(', ')}`;
    if (a.mobiles && a.mobiles.length > 1000) return 'At most 1,000 mobile numbers';
    if (a.app?.minVersion && !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a.app.minVersion)) return 'Versions look like 1.6.0';
    if (a.signedUp?.from && a.signedUp.to && a.signedUp.from > a.signedUp.to) return 'Sign-up "from" is after "to"';
    return null;
}

const n = (x: number) => x.toLocaleString('en-IN');

/** "12,400 match · 7,900 have the app · 3,100 accept offers" (roadmap P14 S2). */
export function countLine(c: AudienceCount, kind: CampaignKind): string {
    return `${n(c.matching)} match · ${n(c.withApp)} have the app · ${n(c.reachable)} ${kind === 'PROMOTIONAL' ? 'accept offers' : 'get updates'}`;
}

/** Typed confirm above 1,000 recipients (roadmap P14 rule 4). */
export const TYPED_CONFIRM_ABOVE = 1000;
export const needsTypedConfirm = (reachable: number) => reachable > TYPED_CONFIRM_ABOVE;

/** One line per filter, for the detail page and the confirm step. */
export function describeAudience(a: Audience, opts?: Pick<CampaignOptions, 'promos' | 'camps'> | null): string[] {
    const out: string[] = [a.role === 'DOCTORS' ? 'Doctors' : 'Patients'];
    const l = a.lifecycle;
    if (l) {
        if (l.stage === 'NEW') out.push(`New, not ordered: signed up ${l.newAfterDays ? `${l.newAfterDays}–` : 'within '}${l.newWithinDays} days ago`);
        else if (l.stage === 'LAPSED') out.push(`Lapsed: no paid order or consult for ${l.lapsedDays}+ days`);
        else out.push(LIFECYCLE_LABEL[l.stage]);
    }
    if (a.service) out.push(`Used: ${a.service.map((s) => SERVICE_LABEL[s]).join(' or ')}`);
    if (a.checkupDue) out.push('Yearly checkup due (a package 11–13 months ago)');
    if (a.abandonedCart) out.push('Left items in the cart');
    if (a.walletMinRupees) out.push(`Wallet ≥ ₹${n(a.walletMinRupees)}`);
    if (a.promo?.used) out.push(a.promo.used === 'ANY' ? 'Has used a promo code' : 'Never used a promo code');
    if (a.promo?.notUsedCodeIds) {
        const codes = a.promo.notUsedCodeIds.map((id) => opts?.promos.find((p) => p.id === id)?.code ?? 'a removed code');
        out.push(`Has not used ${codes.join(', ')}`);
    }
    if (a.referral) out.push(a.referral === 'HAS' ? 'Has referred someone' : 'Never referred anyone');
    if (a.family) out.push(a.family === 'SIXTY_PLUS' ? 'Has a family member aged 60+' : 'Has family members on the account');
    if (a.ageBands) out.push(`Age ${a.ageBands.join(', ')}`);
    if (a.genders) out.push(a.genders.map((g) => GENDER_LABEL[g]).join(' or '));
    if (a.cities) out.push(`City: ${a.cities.join(', ')}`);
    if (a.pincodes) out.push(`Pincodes: ${a.pincodes.length > 6 ? `${a.pincodes.slice(0, 6).join(', ')} +${a.pincodes.length - 6}` : a.pincodes.join(', ')}`);
    if (a.source) {
        const s: string[] = [];
        if (a.source.camp) s.push('any health camp');
        if (a.source.campIds) s.push(...a.source.campIds.map((id) => opts?.camps.find((c) => c.id === id)?.name ?? 'a removed camp'));
        if (a.source.manager) s.push('offline/manager order');
        if (a.source.referral) s.push('referral sign-up');
        out.push(`Came from: ${s.join(' or ')}`);
    }
    if (a.app) {
        const s: string[] = [];
        if (a.app.platforms) s.push(a.app.platforms.map((p) => (p === 'ios' ? 'iOS' : 'Android')).join(' or '));
        if (a.app.minVersion) s.push(`app ${a.app.minVersion}+`);
        if (a.app.openedWithinDays) s.push(`opened in the last ${a.app.openedWithinDays} days`);
        out.push(`App: ${s.join(', ')}`);
    }
    if (a.signedUp) out.push(`Signed up ${a.signedUp.from ? `from ${a.signedUp.from}` : ''}${a.signedUp.from && a.signedUp.to ? ' ' : ''}${a.signedUp.to ? `to ${a.signedUp.to}` : ''}`);
    if (a.mobiles) out.push(`${n(a.mobiles.length)} pasted mobile ${a.mobiles.length === 1 ? 'number' : 'numbers'}`);
    if (a.excludeRecentPayers !== false) out.push('Leaves out people who paid in the last 7 days');
    return out;
}
