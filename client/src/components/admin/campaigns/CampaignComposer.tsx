'use client';
/**
 * P14 S2 composer: kind, text with lock-screen previews, link, audience with a live count,
 * expiry, schedule (IST), the claims checklist, the required test send, then Schedule or Send now.
 *
 * Order the server enforces (campaigns.service.ts): the draft must be saved; its current text must
 * have been sent to the admin's own phone; the confirmed count must equal the server's recount.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Smartphone } from 'lucide-react';
import { Badge, Button, Notice } from '@/components/ui';
import { Field, inputCls } from '@/components/admin/consult/shared';
import { campaigns } from '@/lib/campaigns/api';
import { audienceProblem, cleanAudience, countLine } from '@/lib/campaigns/audience';
import {
    BODY_MAX, KIND_HELP, KIND_LABEL, TITLE_MAX, defaultExpiry, expiryProblem, formatIst, fromIstInput, readsLikeOffer, toIstInput,
} from '@/lib/campaigns/format';
import type { Audience, AudienceCount, Campaign, CampaignDraft, CampaignKind, CampaignOptions } from '@/lib/campaigns/types';
import { errorMessage } from '@/lib/consult/api';
import { cn } from '@/lib/utils';
import { AudienceBuilder } from './AudienceBuilder';
import { LinkPicker } from './LinkPicker';
import { LockScreenPreview } from './LockScreenPreview';
import { SendDialog } from './SendDialog';

/** Roadmap P14 rule 3: a checklist, not auto-detection. */
const CHECKS: Record<CampaignKind, string[]> = {
    PROMOTIONAL: [
        'No cure, treatment or health-result claims ("prevents diabetes", "100% accurate").',
        'Names no test, condition or medicine someone might have (the lock screen is public).',
        'The price or discount is real, and the offer runs until the expiry set here.',
    ],
    SERVICE: [
        'This is something people need to know, not an offer (no discount, sale or code).',
        'No cure, treatment or health-result claims.',
        'Names no test, condition or medicine someone might have (the lock screen is public).',
    ],
};

type Form = { name: string; kind: CampaignKind; title: string; body: string; link: string; audience: Audience; expiresAt: string };

const fromCampaign = (c: Campaign): Form => ({ name: c.name, kind: c.kind, title: c.title, body: c.body, link: c.link, audience: c.audience, expiresAt: c.expiresAt });
const blank = (): Form => ({ name: '', kind: 'PROMOTIONAL', title: '', body: '', link: 'home', audience: { excludeRecentPayers: true }, expiresAt: defaultExpiry() });

function Counter({ n, max }: { n: number; max: number }) {
    return <span className={cn('text-xs tabular-nums', n > max ? 'text-danger' : n > max - 10 ? 'text-warning-ink' : 'text-ink-muted')}>{n}/{max}</span>;
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
    return (
        <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-ink">{title}</h2>
                {aside}
            </div>
            {children}
        </section>
    );
}

export function CampaignComposer({ initial, options, onScheduled }: { initial?: Campaign; options: CampaignOptions; onScheduled: (c: Campaign) => void }) {
    const [campaign, setCampaign] = useState<Campaign | undefined>(initial);
    const [form, setForm] = useState<Form>(() => (initial ? fromCampaign(initial) : blank()));
    const [dirty, setDirty] = useState(!initial);
    const [errors, setErrors] = useState<Partial<Record<keyof Form | 'form', string>>>({});
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [when, setWhen] = useState<'now' | 'later'>(initial?.scheduledFor ? 'later' : 'now');
    const [scheduledInput, setScheduledInput] = useState(initial?.scheduledFor ? toIstInput(initial.scheduledFor) : '');
    const [checked, setChecked] = useState<boolean[]>([false, false, false]);
    const [sendOpen, setSendOpen] = useState(false);

    const set = <K extends keyof Form>(k: K, v: Form[K]) => {
        setForm((f) => ({ ...f, [k]: v }));
        setDirty(true);
        setErrors((e) => ({ ...e, [k]: undefined, form: undefined }));
        // The checklist vouches for the text being sent: new text, tick it again.
        if (k === 'title' || k === 'body' || k === 'link') setChecked([false, false, false]);
    };

    // Switching to an offer: doctors can't get offers. Switching to an update: the checklist changes.
    const setKind = (k: CampaignKind) => {
        setForm((f) => ({ ...f, kind: k, audience: k === 'PROMOTIONAL' && f.audience.role === 'DOCTORS' ? { ...f.audience, role: 'PATIENTS' } : f.audience }));
        setDirty(true);
        setChecked([false, false, false]);
    };

    const audience = useMemo(() => cleanAudience(form.audience, form.kind), [form.audience, form.kind]);
    const problem = audienceProblem(form.audience, form.kind);

    // ── Live count, debounced; only the latest answer is shown ──
    const [count, setCount] = useState<AudienceCount | null>(null);
    const [countError, setCountError] = useState<string | null>(null);
    const [counting, setCounting] = useState(false);
    const seq = useRef(0);
    const audienceKey = JSON.stringify(audience);
    useEffect(() => {
        if (problem) {
            // Drop any count still on its way for the earlier, valid filters.
            seq.current++;
            setCount(null);
            setCountError(problem);
            setCounting(false);
            return;
        }
        const mine = ++seq.current;
        setCounting(true);
        const t = setTimeout(async () => {
            try {
                const c = await campaigns.count(form.kind, audience);
                if (mine === seq.current) { setCount(c); setCountError(null); }
            } catch (e) {
                if (mine === seq.current) { setCount(null); setCountError(errorMessage(e)); }
            } finally {
                if (mine === seq.current) setCounting(false);
            }
        }, 500);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [form.kind, audienceKey, problem]);

    const scheduledFor = when === 'later' ? fromIstInput(scheduledInput) : null;
    const tested = !!campaign && !dirty && campaign.testedVersion === campaign.textVersion;
    const offerish = form.kind === 'SERVICE' && readsLikeOffer(form.title, form.body);

    function validate(): boolean {
        const e: typeof errors = {};
        if (!form.name.trim()) e.name = 'Name the campaign';
        if (!form.title.trim()) e.title = 'Write a title';
        else if (form.title.trim().length > TITLE_MAX) e.title = `Titles are at most ${TITLE_MAX} characters`;
        if (!form.body.trim()) e.body = 'Write the message';
        else if (form.body.trim().length > BODY_MAX) e.body = `Messages are at most ${BODY_MAX} characters`;
        const exp = expiryProblem(form.expiresAt);
        if (exp) e.expiresAt = exp;
        if (problem) e.audience = problem;
        setErrors(e);
        return Object.keys(e).length === 0;
    }

    /** Saves the draft (create or update). Returns the saved campaign, or null if it failed. */
    async function save(): Promise<Campaign | null> {
        if (!validate()) return null;
        setSaving(true);
        const draft: CampaignDraft = { name: form.name.trim(), kind: form.kind, title: form.title.trim(), body: form.body.trim(), link: form.link, audience, expiresAt: form.expiresAt };
        try {
            const saved = campaign ? await campaigns.update(campaign.id, draft) : await campaigns.create(draft);
            setCampaign(saved);
            setForm(fromCampaign(saved));
            setDirty(false);
            // Give the new draft its own URL without remounting the page (a reload reopens it).
            if (!campaign) window.history.replaceState(null, '', `/super-admin/notifications/${saved.id}`);
            return saved;
        } catch (e) {
            setErrors({ form: errorMessage(e) });
            return null;
        } finally {
            setSaving(false);
        }
    }

    async function sendTest() {
        const c = dirty || !campaign ? await save() : campaign;
        if (!c) return;
        setTesting(true);
        try {
            const r = await campaigns.test(c.id);
            setCampaign({ ...c, testedVersion: c.textVersion, tested: true });
            toast.success(`Test sent to ${r.phones === 1 ? 'your phone' : `your ${r.phones} phones`}. Check how it looks.`);
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setTesting(false);
        }
    }

    const schedError = when === 'later'
        ? (!scheduledFor ? 'Pick a date and time' : new Date(scheduledFor) <= new Date() ? 'Pick a time in the future' : expiryProblem(form.expiresAt, new Date(), scheduledFor))
        : null;
    const allChecked = checked.every(Boolean);
    const blockers = [
        !campaign || dirty ? 'Save the draft' : null,
        !tested ? 'Send the test to your phone' : null,
        !allChecked ? 'Tick the checklist' : null,
        schedError,
        problem,
        count && count.reachable === 0 ? 'Nobody can receive it yet' : null,
    ].filter(Boolean) as string[];

    return (
        <div className="space-y-6">
            {errors.form && <Notice tone="danger">{errors.form}</Notice>}

            <Section title="Message" aside={campaign && <Badge tone={tested ? 'success' : 'muted'}>{tested ? 'Tested on your phone' : 'Not tested yet'}</Badge>}>
                <Field label="Campaign name (staff only)" htmlFor="campaign-name" error={errors.name}>
                    <input id="campaign-name" className={inputCls} maxLength={80} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Diwali full-body offer" />
                </Field>

                <div role="radiogroup" aria-label="Kind of message" className="grid gap-2 sm:grid-cols-2">
                    {(['PROMOTIONAL', 'SERVICE'] as CampaignKind[]).map((k) => (
                        <label key={k} className={cn('cursor-pointer rounded-xl border p-3', form.kind === k ? 'border-primary bg-primary-soft' : 'border-border')}>
                            <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                                <input type="radio" name="campaign-kind" value={k} checked={form.kind === k} onChange={() => setKind(k)} />
                                {KIND_LABEL[k]}
                            </span>
                            <span className="mt-1 block text-xs text-ink-muted">{KIND_HELP[k]}</span>
                        </label>
                    ))}
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                    <div className="space-y-3">
                        <div>
                            <div className="mb-1 flex items-center justify-between">
                                <label htmlFor="campaign-title" className="text-sm font-medium text-ink">Title</label>
                                <Counter n={form.title.trim().length} max={TITLE_MAX} />
                            </div>
                            <input id="campaign-title" className={inputCls} value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="Full-body checkup at ₹999" />
                            {errors.title && <p role="alert" className="mt-1 text-xs text-danger">{errors.title}</p>}
                        </div>
                        <div>
                            <div className="mb-1 flex items-center justify-between">
                                <label htmlFor="campaign-body" className="text-sm font-medium text-ink">Message</label>
                                <Counter n={form.body.trim().length} max={BODY_MAX} />
                            </div>
                            <textarea id="campaign-body" className={cn(inputCls, 'min-h-[88px]')} value={form.body} onChange={(e) => set('body', e.target.value)} placeholder="Home sample collection included. Offer ends Sunday." />
                            {errors.body && <p role="alert" className="mt-1 text-xs text-danger">{errors.body}</p>}
                        </div>
                        {offerish && (
                            <Notice tone="warning" title="This reads like an offer">
                                Service updates go to people who did not ask for offers. If this is an offer, switch the kind to Offer.
                            </Notice>
                        )}
                        <Field label="Opens" htmlFor="campaign-link">
                            <LinkPicker value={form.link} onChange={(l) => set('link', l)} fixed={options.links} />
                        </Field>
                    </div>
                    <LockScreenPreview title={form.title} body={form.body} kind={form.kind} />
                </div>
            </Section>

            <Section title="Audience" aside={
                <p className="text-sm tabular-nums text-ink" aria-live="polite" data-testid="live-count">
                    {counting && !count ? 'Counting…' : count ? countLine(count, form.kind) : null}
                </p>
            }>
                {countError && <Notice tone="warning">{countError}</Notice>}
                {errors.audience && !countError && <Notice tone="danger">{errors.audience}</Notice>}
                {count && count.withApp > 0 && count.reachable === 0 && form.kind === 'PROMOTIONAL' && (
                    <p className="text-xs text-ink-muted">Nobody here has switched offers on yet, or their app is older than {options.settings.minAppVersion}.</p>
                )}
                <AudienceBuilder value={form.audience} onChange={(a) => set('audience', a)} kind={form.kind} options={options} />
            </Section>

            <Section title="When">
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                        <p className="text-sm font-medium text-ink">Send</p>
                        <label className="flex items-center gap-2 text-sm text-ink">
                            <input type="radio" name="campaign-when" checked={when === 'now'} onChange={() => setWhen('now')} /> Now
                        </label>
                        <label className="flex items-center gap-2 text-sm text-ink">
                            <input type="radio" name="campaign-when" checked={when === 'later'} onChange={() => setWhen('later')} /> At a time (IST)
                        </label>
                        {when === 'later' && (
                            <input id="campaign-scheduled" type="datetime-local" aria-label="Send at (IST)" className={inputCls} value={scheduledInput} onChange={(e) => setScheduledInput(e.target.value)} />
                        )}
                        {form.kind === 'PROMOTIONAL' && (
                            <p className="text-xs text-ink-muted">Offers wait out quiet hours ({options.settings.quietStart}–{options.settings.quietEnd} IST).</p>
                        )}
                    </div>
                    <Field label="Offer ends (IST)" htmlFor="campaign-expires" error={errors.expiresAt}
                        hint="A phone that was off past this time never shows it. At most 28 days ahead.">
                        <input id="campaign-expires" type="datetime-local" className={inputCls} value={toIstInput(form.expiresAt)}
                            onChange={(e) => { const v = fromIstInput(e.target.value); if (v) set('expiresAt', v); }} />
                    </Field>
                </div>
            </Section>

            <Section title="Before sending">
                <fieldset className="space-y-2">
                    <legend className="mb-1 text-sm font-medium text-ink">Checklist</legend>
                    {CHECKS[form.kind].map((c, i) => (
                        <label key={`${form.kind}-${i}`} className="flex items-start gap-2 text-sm text-ink">
                            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked[i]} onChange={(e) => setChecked((x) => x.map((v, j) => (j === i ? e.target.checked : v)))} />
                            {c}
                        </label>
                    ))}
                </fieldset>

                <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" onClick={save} loading={saving} disabled={!dirty && !!campaign}>{campaign ? 'Save changes' : 'Save draft'}</Button>
                    <Button variant="secondary" onClick={sendTest} loading={testing} disabled={saving}>
                        <Smartphone className="h-4 w-4" aria-hidden /> Send test to my phone
                    </Button>
                    <Button onClick={() => setSendOpen(true)} disabled={blockers.length > 0}>
                        {when === 'later' ? 'Schedule…' : 'Send now…'}
                    </Button>
                </div>
                {blockers.length > 0 && <p className="text-xs text-ink-muted" data-testid="blockers">To send: {blockers.join(' · ')}</p>}
                <p className="text-xs text-ink-muted">The test goes to every phone where you are signed in to the DocNow app. Changing the title, message, link or kind needs a new test.</p>
            </Section>

            {campaign && (
                <SendDialog campaign={campaign} scheduledFor={when === 'later' ? scheduledFor : null} open={sendOpen} onOpenChange={setSendOpen}
                    onDone={(r) => {
                        setSendOpen(false);
                        const late = new Date(r.startsAt).getTime() - new Date(r.campaign.scheduledFor ?? r.startsAt).getTime() > 60_000;
                        toast.success(late ? `Scheduled. Quiet hours: it starts at ${formatIst(r.startsAt)}.` : when === 'later' ? 'Scheduled' : 'Sending has started');
                        onScheduled(r.campaign);
                    }} />
            )}
        </div>
    );
}
