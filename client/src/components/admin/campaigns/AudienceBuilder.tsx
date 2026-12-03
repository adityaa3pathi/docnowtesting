'use client';
/**
 * P14 audience builder: filter groups (AND between groups, OR inside one), presets and saved
 * audiences. Only account, order and app facts: no filter can pick people by what they tested
 * for, reports, prescriptions or specialty (roadmap P14 rule 2).
 */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { inputCls } from '@/components/admin/consult/shared';
import { campaigns } from '@/lib/campaigns/api';
import { errorMessage } from '@/lib/consult/api';
import { GENDER_LABEL, LIFECYCLE_LABEL, PRESETS, SERVICE_LABEL, cleanAudience, parseList } from '@/lib/campaigns/audience';
import { AGE_BANDS, GENDERS, type Audience, type CampaignKind, type CampaignOptions, type LifecycleStage, type SavedAudience } from '@/lib/campaigns/types';
import { cn } from '@/lib/utils';

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
    return (
        <fieldset className="space-y-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
            <legend className="text-sm font-semibold text-ink">{title}</legend>
            {hint && <p className="text-xs text-ink-muted">{hint}</p>}
            {children}
        </fieldset>
    );
}

function Chips<T extends string>({ options, value, onChange, disabled, label }: {
    options: { id: T; label: string; disabled?: boolean }[];
    value: T[] | undefined;
    onChange: (v: T[] | undefined) => void;
    disabled?: boolean;
    label: string;
}) {
    const set = new Set(value ?? []);
    return (
        <div role="group" aria-label={label} className="flex flex-wrap gap-2">
            {options.map((o) => {
                const on = set.has(o.id);
                return (
                    <button key={o.id} type="button" aria-pressed={on} disabled={disabled || o.disabled}
                        onClick={() => {
                            const next = new Set(set);
                            if (on) next.delete(o.id); else next.add(o.id);
                            onChange(next.size ? options.map((x) => x.id).filter((id) => next.has(id)) : undefined);
                        }}
                        className={cn('rounded-full border px-3 py-1 text-sm', on ? 'border-primary bg-primary text-on-primary' : 'border-border bg-surface text-ink hover:border-primary/40', 'disabled:opacity-50')}>
                        {o.label}
                    </button>
                );
            })}
        </div>
    );
}

function Check({ id, label, checked, onChange, disabled }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
    return (
        <label htmlFor={id} className="flex items-center gap-2 text-sm text-ink">
            <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
            {label}
        </label>
    );
}

const num = (v: string) => (v === '' ? undefined : Number(v));

/**
 * The first `n` choices plus every selected one, so a value picked earlier (a saved audience, a
 * copy) stays visible and is never dropped when another chip in the group is toggled.
 */
export function withSelected<T>(all: T[], selected: string[] | undefined, n: number, id: (x: T) => string, label: (x: T) => string) {
    const shown = all.slice(0, n);
    const ids = new Set(shown.map(id));
    const extra = (selected ?? []).filter((v) => !ids.has(v)).map((v) => {
        const known = all.find((x) => id(x) === v);
        return known ? { id: v, label: label(known) } : { id: v, label: `${v} (no longer listed)` };
    });
    return [...shown.map((x) => ({ id: id(x), label: label(x) })), ...extra];
}

/** A pasted list (pincodes, mobiles) that keeps what was typed while parsing it into the audience. */
function ListBox({ id, value, onChange, placeholder, disabled, label }: { id: string; value: string[] | undefined; onChange: (v: string[] | undefined) => void; placeholder: string; disabled?: boolean; label: string }) {
    const [text, setText] = useState((value ?? []).join(', '));
    useEffect(() => {
        // A preset or saved audience replaced the list: show it.
        if (parseList(text).join(',') !== (value ?? []).join(',')) setText((value ?? []).join(', '));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);
    return (
        <textarea id={id} aria-label={label} className={cn(inputCls, 'min-h-[64px]')} placeholder={placeholder} value={text} disabled={disabled}
            onChange={(e) => { setText(e.target.value); const l = parseList(e.target.value); onChange(l.length ? l : undefined); }} />
    );
}

export function AudienceBuilder({ value, onChange, kind, options, disabled }: {
    value: Audience;
    onChange: (a: Audience) => void;
    kind: CampaignKind;
    options: CampaignOptions;
    disabled?: boolean;
}) {
    const a = value;
    const set = (patch: Partial<Audience>) => onChange({ ...a, ...patch });
    const offers = kind === 'PROMOTIONAL';
    const [saved, setSaved] = useState<SavedAudience[]>([]);
    const [saveName, setSaveName] = useState('');
    const [savingAudience, setSavingAudience] = useState(false);
    const [presetNote, setPresetNote] = useState<string | null>(null);

    useEffect(() => {
        campaigns.audiences().then(setSaved).catch(() => setSaved([]));
    }, []);

    const stage = a.lifecycle?.stage;
    const setLifecycle = (s: LifecycleStage | '') =>
        set({ lifecycle: s ? { stage: s, ...(s === 'NEW' ? { newWithinDays: 30, newAfterDays: 3 } : {}), ...(s === 'LAPSED' ? { lapsedDays: 180 } : {}) } : undefined });

    async function saveCurrent() {
        if (!saveName.trim()) return;
        setSavingAudience(true);
        try {
            const s = await campaigns.saveAudience(saveName.trim(), cleanAudience(a, kind));
            setSaved((x) => [...x, s].sort((p, q) => p.name.localeCompare(q.name)));
            setSaveName('');
            toast.success('Audience saved');
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setSavingAudience(false);
        }
    }

    async function removeSaved(s: SavedAudience) {
        if (!window.confirm(`Delete the saved audience "${s.name}"? Campaigns that used it keep their own copy.`)) return;
        try {
            await campaigns.deleteAudience(s.id);
            setSaved((x) => x.filter((y) => y.id !== s.id));
        } catch (e) {
            toast.error(errorMessage(e));
        }
    }

    return (
        <div className="space-y-4">
            <div className="space-y-2">
                <p className="text-sm font-medium text-ink">Start from</p>
                <div className="flex flex-wrap gap-2">
                    {PRESETS.map((p) => (
                        <button key={p.id} type="button" disabled={disabled || !offers}
                            title={offers ? undefined : 'Presets are offers; switch the kind to Offer'}
                            onClick={() => { onChange({ ...p.audience, excludeRecentPayers: true }); setPresetNote(p.note ?? null); }}
                            className="rounded-lg border border-border bg-surface-subtle px-3 py-1.5 text-sm text-ink hover:border-primary/40 disabled:opacity-50">
                            {p.label}
                        </button>
                    ))}
                </div>
                {presetNote && <p className="text-xs text-warning-ink">{presetNote}</p>}
                {saved.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-ink-muted">Saved:</span>
                        {saved.map((s) => (
                            <span key={s.id} className="inline-flex items-center rounded-lg border border-border">
                                <button type="button" disabled={disabled} className="px-3 py-1 text-sm text-ink hover:bg-surface-subtle" onClick={() => { onChange(s.filters); setPresetNote(null); }}>
                                    {s.name}
                                </button>
                                <button type="button" aria-label={`Delete saved audience ${s.name}`} className="border-l border-border px-2 py-1 text-ink-muted hover:text-danger" onClick={() => removeSaved(s)}>
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                                </button>
                            </span>
                        ))}
                    </div>
                )}
            </div>

            <Group title="Who">
                <Chips label="Role" value={[a.role ?? 'PATIENTS']} disabled={disabled}
                    onChange={(v) => set({ role: v?.includes('DOCTORS') && a.role !== 'DOCTORS' ? 'DOCTORS' : 'PATIENTS' })}
                    options={[{ id: 'PATIENTS', label: 'Patients' }, { id: 'DOCTORS', label: 'Doctors', disabled: offers }]} />
                {offers && <p className="text-xs text-ink-muted">Doctors get service updates only.</p>}
            </Group>

            <Group title="Lifecycle">
                <div className="grid gap-2 sm:grid-cols-3">
                    <select id="aud-stage" aria-label="Lifecycle" className={inputCls} value={stage ?? ''} disabled={disabled} onChange={(e) => setLifecycle(e.target.value as LifecycleStage | '')}>
                        <option value="">Anyone</option>
                        {(Object.keys(LIFECYCLE_LABEL) as LifecycleStage[]).map((s) => <option key={s} value={s}>{LIFECYCLE_LABEL[s]}</option>)}
                    </select>
                    {stage === 'NEW' && (
                        <>
                            <label className="text-xs text-ink-muted">Signed up within (days)
                                <input id="aud-new-within" type="number" min={1} max={365} className={inputCls} disabled={disabled} value={a.lifecycle?.newWithinDays ?? ''}
                                    onChange={(e) => set({ lifecycle: { ...a.lifecycle!, newWithinDays: num(e.target.value) } })} />
                            </label>
                            <label className="text-xs text-ink-muted">and at least (days ago)
                                <input id="aud-new-after" type="number" min={0} max={364} className={inputCls} disabled={disabled} value={a.lifecycle?.newAfterDays ?? ''}
                                    onChange={(e) => set({ lifecycle: { ...a.lifecycle!, newAfterDays: num(e.target.value) } })} />
                            </label>
                        </>
                    )}
                    {stage === 'LAPSED' && (
                        <select id="aud-lapsed" aria-label="Lapsed for" className={inputCls} disabled={disabled} value={a.lifecycle?.lapsedDays ?? 180}
                            onChange={(e) => set({ lifecycle: { stage: 'LAPSED', lapsedDays: Number(e.target.value) as 90 | 180 | 365 } })}>
                            <option value={90}>No order for 90+ days</option>
                            <option value={180}>No order for 180+ days</option>
                            <option value={365}>No order for 365+ days</option>
                        </select>
                    )}
                </div>
            </Group>

            <Group title="Service used" hint="Paid lab orders and paid consults. The specialty is never used.">
                <Chips label="Service used" value={a.service} disabled={disabled} onChange={(v) => set({ service: v })}
                    options={(Object.keys(SERVICE_LABEL) as (keyof typeof SERVICE_LABEL)[]).map((id) => ({ id, label: SERVICE_LABEL[id] }))} />
            </Group>

            <Group title="Orders, cart and wallet">
                <Check id="aud-checkup" label="Yearly checkup due (bought a health package 11–13 months ago)" checked={!!a.checkupDue} disabled={disabled} onChange={(v) => set({ checkupDue: v || undefined })} />
                <Check id="aud-cart" label="Left items in the cart (2 hours to 7 days ago, no order since)" checked={!!a.abandonedCart} disabled={disabled} onChange={(v) => set({ abandonedCart: v || undefined })} />
                <label className="flex items-center gap-2 text-sm text-ink">Wallet balance at least ₹
                    <input id="aud-wallet" type="number" min={1} className={cn(inputCls, 'w-32')} disabled={disabled} value={a.walletMinRupees ?? ''} onChange={(e) => set({ walletMinRupees: num(e.target.value) })} />
                </label>
            </Group>

            <Group title="Promos and referrals">
                <div className="grid gap-2 sm:grid-cols-2">
                    <select id="aud-promo-used" aria-label="Promo use" className={inputCls} disabled={disabled} value={a.promo?.used ?? ''}
                        onChange={(e) => set({ promo: { ...a.promo, used: (e.target.value || undefined) as 'ANY' | 'NEVER' | undefined } })}>
                        <option value="">Any promo history</option>
                        <option value="ANY">Has used a promo code</option>
                        <option value="NEVER">Never used a promo code</option>
                    </select>
                    <select id="aud-referral" aria-label="Referral" className={inputCls} disabled={disabled} value={a.referral ?? ''}
                        onChange={(e) => set({ referral: (e.target.value || undefined) as 'HAS' | 'NEVER' | undefined })}>
                        <option value="">Any referral history</option>
                        <option value="HAS">Has referred someone</option>
                        <option value="NEVER">Never referred anyone</option>
                    </select>
                </div>
                {(options.promos.length > 0 || !!a.promo?.notUsedCodeIds?.length) && (
                    <div>
                        <p className="mb-1 text-xs text-ink-muted">Leave out people who already used:</p>
                        <Chips label="Has not used promo code" value={a.promo?.notUsedCodeIds} disabled={disabled}
                            onChange={(v) => set({ promo: { ...a.promo, notUsedCodeIds: v?.slice(0, 20) } })}
                            options={withSelected(options.promos, a.promo?.notUsedCodeIds, 40, (p) => p.id, (p) => (p.isActive ? p.code : `${p.code} (off)`))} />
                    </div>
                )}
            </Group>

            <Group title="Family">
                <select id="aud-family" aria-label="Family" className={inputCls} disabled={disabled} value={a.family ?? ''}
                    onChange={(e) => set({ family: (e.target.value || undefined) as 'ANY' | 'SIXTY_PLUS' | undefined })}>
                    <option value="">Anyone</option>
                    <option value="ANY">Has family members on the account</option>
                    <option value="SIXTY_PLUS">Has a family member aged 60+</option>
                </select>
            </Group>

            {offers && (
                <Group title="Account holder" hint="For offers only.">
                    <Chips label="Age band" value={a.ageBands} disabled={disabled} onChange={(v) => set({ ageBands: v })} options={AGE_BANDS.map((b) => ({ id: b, label: b }))} />
                    <Chips label="Gender" value={a.genders} disabled={disabled} onChange={(v) => set({ genders: v })} options={GENDERS.map((g) => ({ id: g, label: GENDER_LABEL[g] }))} />
                </Group>
            )}

            <Group title="Where" hint="From the pincode of the latest paid booking, else the saved address.">
                {options.cities.length > 0 || a.cities?.length ? (
                    <Chips label="City" value={a.cities} disabled={disabled} onChange={(v) => set({ cities: v })}
                        options={withSelected(options.cities, a.cities, 30, (c) => c.city, (c) => `${c.city} (${c.people.toLocaleString('en-IN')})`)} />
                ) : (
                    <p className="text-xs text-ink-muted">No cities yet: they fill in as pincodes are looked up.</p>
                )}
                <ListBox id="aud-pincodes" label="Pincodes or prefixes" value={a.pincodes} disabled={disabled} onChange={(v) => set({ pincodes: v })} placeholder="Pincodes or prefixes, e.g. 226010, 2260" />
            </Group>

            <Group title="Came from">
                <div className="flex flex-wrap gap-4">
                    <Check id="aud-src-camp" label="Any health camp" checked={!!a.source?.camp} disabled={disabled} onChange={(v) => set({ source: { ...a.source, camp: v || undefined } })} />
                    <Check id="aud-src-manager" label="Offline / manager order" checked={!!a.source?.manager} disabled={disabled} onChange={(v) => set({ source: { ...a.source, manager: v || undefined } })} />
                    <Check id="aud-src-referral" label="Referral sign-up" checked={!!a.source?.referral} disabled={disabled} onChange={(v) => set({ source: { ...a.source, referral: v || undefined } })} />
                </div>
                {(options.camps.length > 0 || !!a.source?.campIds?.length) && (
                    <Chips label="Named camp" value={a.source?.campIds} disabled={disabled} onChange={(v) => set({ source: { ...a.source, campIds: v?.slice(0, 20) } })}
                        options={withSelected(options.camps, a.source?.campIds, 30, (c) => c.id, (c) => `${c.name}, ${c.city}`)} />
                )}
            </Group>

            <Group title="App">
                <Chips label="Platform" value={a.app?.platforms} disabled={disabled} onChange={(v) => set({ app: { ...a.app, platforms: v } })}
                    options={[{ id: 'android', label: 'Android' }, { id: 'ios', label: 'iOS' }]} />
                <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-xs text-ink-muted">App version at least
                        <input id="aud-app-version" className={inputCls} placeholder={options.settings.minAppVersion} disabled={disabled} value={a.app?.minVersion ?? ''}
                            onChange={(e) => set({ app: { ...a.app, minVersion: e.target.value || undefined } })} />
                    </label>
                    <label className="text-xs text-ink-muted">Opened the app in the last (days)
                        <input id="aud-app-opened" type="number" min={1} max={365} className={inputCls} disabled={disabled} value={a.app?.openedWithinDays ?? ''}
                            onChange={(e) => set({ app: { ...a.app, openedWithinDays: num(e.target.value) } })} />
                    </label>
                </div>
            </Group>

            <Group title="Signed up">
                <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-xs text-ink-muted">From
                        <input id="aud-signup-from" type="date" className={inputCls} disabled={disabled} value={a.signedUp?.from ?? ''} onChange={(e) => set({ signedUp: { ...a.signedUp, from: e.target.value || undefined } })} />
                    </label>
                    <label className="text-xs text-ink-muted">To
                        <input id="aud-signup-to" type="date" className={inputCls} disabled={disabled} value={a.signedUp?.to ?? ''} onChange={(e) => set({ signedUp: { ...a.signedUp, to: e.target.value || undefined } })} />
                    </label>
                </div>
            </Group>

            <Group title="Test list" hint="Paste mobile numbers of existing users (up to 1,000). Other filters still apply.">
                <ListBox id="aud-mobiles" label="Mobile numbers" value={a.mobiles} disabled={disabled} onChange={(v) => set({ mobiles: v })} placeholder="9876543210, 9123456780" />
            </Group>

            <Group title="Always">
                <Check id="aud-recent" label="Leave out people who paid in the last 7 days" checked={a.excludeRecentPayers !== false} disabled={disabled} onChange={(v) => set({ excludeRecentPayers: v })} />
                <p className="text-xs text-ink-muted">Deleted and blocked accounts and staff are always left out. Offers go only to people who switched them on.</p>
            </Group>

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                <input aria-label="Name for this audience" className={cn(inputCls, 'max-w-xs')} placeholder="Save these filters as…" value={saveName} maxLength={60} disabled={disabled} onChange={(e) => setSaveName(e.target.value)} />
                <Button type="button" size="sm" variant="secondary" disabled={disabled || !saveName.trim()} loading={savingAudience} onClick={saveCurrent}>Save audience</Button>
                <span className="text-xs text-ink-muted">Saves the filters, not the people: it is recounted each time.</span>
            </div>
        </div>
    );
}
