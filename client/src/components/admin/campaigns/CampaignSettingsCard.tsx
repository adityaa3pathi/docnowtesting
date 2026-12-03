'use client';
/** P14 campaign settings (SystemConfig `push_campaigns`): offer caps, quiet hours, oldest app version. */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui';
import { Field, inputCls } from '@/components/admin/consult/shared';
import { campaigns } from '@/lib/campaigns/api';
import type { CampaignSettings } from '@/lib/campaigns/types';
import { errorMessage } from '@/lib/consult/api';

export function CampaignSettingsCard({ settings, onSaved }: { settings: CampaignSettings; onSaved: (s: CampaignSettings) => void }) {
    const [form, setForm] = useState(settings);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => setForm(settings), [settings]);
    const dirty = JSON.stringify(form) !== JSON.stringify(settings);

    async function save() {
        if (form.weeklyCap < form.dailyCap) { setError('The weekly cap must be at least the daily cap'); return; }
        setSaving(true);
        setError(null);
        try {
            const s = await campaigns.saveSettings(form);
            onSaved(s);
            toast.success('Settings saved');
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setSaving(false);
        }
    }

    return (
        <section className="space-y-4 rounded-2xl border border-border bg-surface p-4 sm:p-5">
            <div>
                <h2 className="text-lg font-semibold text-ink">Settings</h2>
                <p className="text-sm text-ink-muted">Apply to every offer. Service updates are not capped and send any time.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-5">
                <Field label="Offers a day" htmlFor="set-daily">
                    <input id="set-daily" type="number" min={1} max={5} className={inputCls} value={form.dailyCap} onChange={(e) => setForm({ ...form, dailyCap: Number(e.target.value) })} />
                </Field>
                <Field label="Offers a week" htmlFor="set-weekly">
                    <input id="set-weekly" type="number" min={1} max={20} className={inputCls} value={form.weeklyCap} onChange={(e) => setForm({ ...form, weeklyCap: Number(e.target.value) })} />
                </Field>
                <Field label="Quiet from (IST)" htmlFor="set-quiet-start">
                    <input id="set-quiet-start" type="time" className={inputCls} value={form.quietStart} onChange={(e) => setForm({ ...form, quietStart: e.target.value })} />
                </Field>
                <Field label="Quiet until (IST)" htmlFor="set-quiet-end">
                    <input id="set-quiet-end" type="time" className={inputCls} value={form.quietEnd} onChange={(e) => setForm({ ...form, quietEnd: e.target.value })} />
                </Field>
                <Field label="Oldest app version" htmlFor="set-min-app" hint="Older apps lack the offer channel and links.">
                    <input id="set-min-app" className={inputCls} value={form.minAppVersion} onChange={(e) => setForm({ ...form, minAppVersion: e.target.value.trim() })} />
                </Field>
            </div>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
            <Button size="sm" onClick={save} disabled={!dirty} loading={saving}>Save settings</Button>
        </section>
    );
}
