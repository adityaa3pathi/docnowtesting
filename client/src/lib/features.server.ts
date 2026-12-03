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
    const jar = await cookies();
    const access = jar.get('docnow_access')?.value;
    try {
        const res = await fetch(`${serverApiBase()}/features`, {
            cache: 'no-store',
            headers: access ? { cookie: `docnow_access=${access}` } : {},
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        return res.ok ? parseFeatures(await res.json()) : ALL_OFF;
    } catch {
        return ALL_OFF;
    }
}

/**
 * 'on' / 'off' for this visitor, or 'refresh' when the answer was off but only because the 15-minute
 * access cookie has lapsed while the 30-day CSRF cookie shows a session: the browser should
 * refresh the session once and ask again (a tester opening a bookmarked page).
 */
export async function serverFeatureAccess(key: FeatureKey): Promise<'on' | 'off' | 'refresh'> {
    // On for everyone (the cached public answer): no per-request call. Off may be on for this visitor.
    if ((await publicFeatures())[key]) return 'on';
    if ((await requestFeatures())[key]) return 'on';
    const jar = await cookies();
    return !jar.get('docnow_access') && jar.get('docnow_csrf') ? 'refresh' : 'off';
}

/** For server layouts that have nothing to show while refreshing: plain 404 unless on. */
export async function requireServerFeature(key: FeatureKey): Promise<void> {
    if ((await serverFeatureAccess(key)) !== 'on') notFound();
}
