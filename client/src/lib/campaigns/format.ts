/** P14 composer and list helpers: text limits, lock-screen previews, IST times, labels. */
import type { Tone } from '@/components/ui';
import type { Campaign, CampaignKind, CampaignStats, CampaignStatus } from './types';
import { upperAmPm } from '@/utils/formatters';

/** Same limits as the server (campaigns.service.ts). */
export const TITLE_MAX = 50;
export const BODY_MAX = 150;
export const MAX_EXPIRY_DAYS = 28;

/**
 * Roughly what a lock screen shows before cutting text off. Real cut-offs depend on the phone,
 * font size and language, so the preview says "about".
 */
export const PREVIEW_LIMITS = {
    ios: { title: 36, body: 110 },
    android: { title: 40, body: 48 },
} as const;

export function cut(text: string, max: number): { shown: string; cut: boolean } {
    const t = text.trim().replace(/\s+/g, ' ');
    return t.length <= max ? { shown: t, cut: false } : { shown: `${t.slice(0, max - 1).trimEnd()}…`, cut: true };
}

/**
 * Words that read like an offer. A service update must not be an offer in disguise (it goes to
 * people who never opted in), so the composer warns. A warning only: the admin decides.
 */
const OFFER_WORDS = /(\d+\s?%|₹\s?\d|\brs\.?\s?\d|\boff\b|discount|offer|sale\b|cashback|coupon|promo|\bcode\b|\bfree\b|\bdeal|\bsave\b|limited time|hurry)/i;
export const readsLikeOffer = (...texts: string[]) => texts.some((t) => OFFER_WORDS.test(t));

export const KIND_LABEL: Record<CampaignKind, string> = { PROMOTIONAL: 'Offer', SERVICE: 'Service update' };
export const KIND_HELP: Record<CampaignKind, string> = {
    PROMOTIONAL: 'Offers, packages, festive sales. Only people who switched on offers get it, at most 1 a day and 3 a week, never in quiet hours. Silent, on the Offers channel.',
    SERVICE: 'Something people need to know: an outage, a holiday lab schedule, a policy change. Goes to everyone who has the app (unless they turned updates off), any time. Never an offer.',
};

export const STATUS_LABEL: Record<CampaignStatus, { label: string; tone: Tone }> = {
    DRAFT: { label: 'Draft', tone: 'muted' },
    SCHEDULED: { label: 'Scheduled', tone: 'info' },
    SENDING: { label: 'Sending', tone: 'warning' },
    SENT: { label: 'Sent', tone: 'success' },
    CANCELLED: { label: 'Cancelled', tone: 'muted' },
    FAILED: { label: 'Failed', tone: 'danger' },
};

/** Send-time skip reasons (campaigns.sender.ts), in the admin's words. */
export const SKIP_REASON_LABEL: Record<string, string> = {
    OPTED_OUT: 'Switched offers or updates off',
    INACTIVE: 'Account deleted or blocked',
    NOT_TESTER: 'Not a tester (push campaigns were off)',
    NO_APP: 'No phone with the app',
    CAPPED: 'Daily or weekly offer cap reached',
    EXPIRED: 'Expired before it could be sent',
    CANCELLED: 'Cancelled',
    INTERRUPTED: 'Sending was interrupted',
    SEND_ERROR: 'Could not reach Expo',
    REJECTED: 'Expo refused the push (old or invalid phone token)',
    FAILED: 'Failed',
};

export const cancellable = (s: CampaignStatus) => s === 'SCHEDULED' || s === 'SENDING';
export const isLive = (s: CampaignStatus) => s === 'SCHEDULED' || s === 'SENDING';

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : '—');
export const openRate = (s: CampaignStats) => pct(s.opened, s.sent);
export const deliveryRate = (s: CampaignStats) => pct(s.delivered, s.sent);

/** "Lab tests", or "Test: Thyroid profile (CODE)" when the catalog name is known. */
export function linkLabel(link: string, fixed: Record<string, string> | undefined, name?: string): string {
    if (fixed && link in fixed) return fixed[link];
    const [kind, code] = link.split('/');
    const what = kind === 'packages' ? 'Package' : 'Test';
    return name ? `${what}: ${name}` : `${what} ${code}`;
}

// ─── IST times (the composer always works in IST, whatever the browser's zone) ────────────────

const IST_MS = 330 * 60_000;

/** An instant → the value of an <input type="datetime-local"> showing IST wall time. */
export function toIstInput(d: Date | string): string {
    return new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 16);
}

/** A datetime-local value read as IST → ISO instant, or null when empty or invalid. */
export function fromIstInput(v: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
    const d = new Date(`${v}:00+05:30`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function formatIst(d: string | Date | null | undefined): string {
    if (!d) return '—';
    return upperAmPm(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(d))) + ' IST';
}

/** Default expiry for a new draft: 3 days from now, on the minute. */
export function defaultExpiry(now = new Date()): string {
    const d = new Date(now.getTime() + 3 * 86_400_000);
    d.setUTCSeconds(0, 0);
    return d.toISOString();
}

/** Mirrors the server's expiry rules, so the form says why before saving. */
export function expiryProblem(expiresAt: string | null, now = new Date(), scheduledFor?: string | null): string | null {
    if (!expiresAt) return 'Pick when the offer ends';
    const t = new Date(expiresAt).getTime();
    if (t <= now.getTime() + 15 * 60_000) return 'The offer must stay open at least 15 minutes from now';
    if (t > now.getTime() + MAX_EXPIRY_DAYS * 86_400_000) return `Expiry can be at most ${MAX_EXPIRY_DAYS} days ahead`;
    if (scheduledFor && t <= new Date(scheduledFor).getTime()) return 'It would expire before it is sent';
    return null;
}

/** The scheduled time to show in the list: when it went, or when it will go. */
export const whenText = (c: Pick<Campaign, 'status' | 'scheduledFor' | 'startedAt'>) =>
    c.status === 'DRAFT' ? 'Not scheduled' : formatIst(c.startedAt ?? c.scheduledFor);
