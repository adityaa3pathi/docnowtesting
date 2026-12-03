/**
 * Feature flags read on the Next.js server. Two kinds:
 * - publicFeatures(): what a logged-out visitor sees. No cookies, cached 30 s, so static pages stay
 *   static (the home page and root layout use it).
 * - requestFeatures(): for this visitor, forwarding their session cookie. Used by page gates that
 *   must 404 for non-testers before any HTML is sent.
 * Any failure (API down, old API without /features) reads as everything off.
 */
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { ALL_OFF, parseFeatures, type FeatureKey, type Features } from './features';

/** Same choice as next.config.ts's rewrite target: an absolute URL the Next server can reach. */
export function serverApiBase(): string {
    const candidates = [process.env.API_URL, process.env.NEXT_PUBLIC_API_URL];
    const absolute = candidates.find((u) => !!u && /^https?:\/\//.test(u));
    return (absolute ?? 'http://localhost:5000/api').replace(/\/+$/, '');
}

const TIMEOUT_MS = 3000;

export async function publicFeatures(): Promise<Features> {
    try {
        const res = await fetch(`${serverApiBase()}/features`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        return res.ok ? parseFeatures(await res.json()) : ALL_OFF;
    } catch {
        return ALL_OFF;
    }
}

export async function requestFeatures(): Promise<Features> {
    return (await requestAnswer()).features;
}

/** The visitor's flags, and whether the API refused the access cookie they sent. */
async function requestAnswer(): Promise<{ features: Features; sessionRejected: boolean }> {
    const jar = await cookies();
    const access = jar.get('docnow_access')?.value;
    try {
        const res = await fetch(`${serverApiBase()}/features`, {
            cache: 'no-store',
            headers: access ? { cookie: `docnow_access=${access}` } : {},
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return { features: ALL_OFF, sessionRejected: false };
        const body = await res.json();
        return { features: parseFeatures(body), sessionRejected: body?.sessionRejected === true };
    } catch {
        return { features: ALL_OFF, sessionRejected: false };
    }
}

/**
 * 'on' / 'off' for this visitor, or 'refresh' when the answer was off but only because the access
 * cookie lapsed (15 minutes) or was refused (rotated by another device, revoked) while the 30-day
 * CSRF cookie shows a session: the browser should renew the session once and ask again.
 */
export async function serverFeatureAccess(key: FeatureKey): Promise<'on' | 'off' | 'refresh'> {
    // On for everyone (the cached public answer): no per-request call. Off may be on for this visitor.
    if ((await publicFeatures())[key]) return 'on';
    const answer = await requestAnswer();
    if (answer.features[key]) return 'on';
    const jar = await cookies();
    const noUsableAccess = !jar.get('docnow_access') || answer.sessionRejected;
    return noUsableAccess && jar.get('docnow_csrf') ? 'refresh' : 'off';
}

/** For server layouts that have nothing to show while refreshing: plain 404 unless on. */
export async function requireServerFeature(key: FeatureKey): Promise<void> {
    if ((await serverFeatureAccess(key)) !== 'on') notFound();
}
