'use client';
/** Doctor settlement settings (P13): gateway charge, penalties, removal line, DocNow GSTIN. Audited on the server. */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Button, Notice } from '@/components/ui';
import { ErrorState, LoadingBlock } from '@/components/consult/States';
import { useApi } from '@/hooks/useApi';
import { admin, errorMessage } from '@/lib/consult/api';
import { bpsToPercentText, paiseToRupeesText, percentToBps, rupeesToPaise, type SettlementSettings } from '@/lib/consult/settlement';
import { Field, inputCls } from '../shared';

type Form = { gatewayFee: string; gatewayGst: string; penaltyFirst: string; penaltyFirstCount: string; penaltyLater: string; removalAfter: string; gstin: string };

const toForm = (s: SettlementSettings): Form => ({
    gatewayFee: bpsToPercentText(s.gatewayFeeBps),
    gatewayGst: bpsToPercentText(s.gatewayGstBps),
    penaltyFirst: paiseToRupeesText(s.penaltyFirstPaise),
    penaltyFirstCount: String(s.penaltyFirstCount),
    penaltyLater: paiseToRupeesText(s.penaltyLaterPaise),
    removalAfter: String(s.removalAfter),
    gstin: s.docnowGstin ?? '',
});

const whole = (t: string, min: number, max: number) => (/^\d{1,2}$/.test(t.trim()) && +t >= min && +t <= max ? +t : null);

/** The form as settings, or the first problem to show. */
export function parseSettingsForm(f: Form): { settings: SettlementSettings } | { field: keyof Form; error: string } {
    const gatewayFeeBps = percentToBps(f.gatewayFee);
    if (gatewayFeeBps == null || gatewayFeeBps > 1000) return { field: 'gatewayFee', error: 'Enter a percentage up to 10, e.g. 2.2' };
    const gatewayGstBps = percentToBps(f.gatewayGst);
    if (gatewayGstBps == null || gatewayGstBps > 5000) return { field: 'gatewayGst', error: 'Enter a percentage up to 50, e.g. 18' };
    const penaltyFirstPaise = rupeesToPaise(f.penaltyFirst);
    if (penaltyFirstPaise == null || penaltyFirstPaise > 10_000_000) return { field: 'penaltyFirst', error: 'Enter an amount in rupees' };
    const penaltyFirstCount = whole(f.penaltyFirstCount, 0, 31);
    if (penaltyFirstCount == null) return { field: 'penaltyFirstCount', error: 'Enter a number from 0 to 31' };
    const penaltyLaterPaise = rupeesToPaise(f.penaltyLater);
    if (penaltyLaterPaise == null || penaltyLaterPaise > 10_000_000) return { field: 'penaltyLater', error: 'Enter an amount in rupees' };
    const removalAfter = whole(f.removalAfter, 1, 31);
    if (removalAfter == null) return { field: 'removalAfter', error: 'Enter a number from 1 to 31' };
    const gstin = f.gstin.trim().toUpperCase();
    if (gstin && !/^[0-9A-Z]{15}$/.test(gstin)) return { field: 'gstin', error: 'A GSTIN is 15 letters and digits' };
    return { settings: { gatewayFeeBps, gatewayGstBps, penaltyFirstPaise, penaltyFirstCount, penaltyLaterPaise, removalAfter, docnowGstin: gstin || null } };
}

export function SettlementSettingsCard() {
    const { data, error, loading, refetch, setData } = useApi(() => admin.settlementSettings(), []);
    const [form, setForm] = useState<Form | null>(null);
    const [problem, setProblem] = useState<{ field: keyof Form; error: string } | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (data) setForm(toForm(data));
    }, [data]);

    const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f));
    const err = (k: keyof Form) => (problem?.field === k ? problem.error : undefined);

    async function save() {
        if (!form) return;
        const parsed = parseSettingsForm(form);
        if ('error' in parsed) return setProblem(parsed);
        setProblem(null);
        setBusy(true);
        try {
            setData(await admin.saveSettlementSettings(parsed.settings));
            toast.success('Settlement settings saved');
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5" aria-labelledby="settle-settings-h">
            <div>
                <h2 id="settle-settings-h" className="text-lg font-semibold text-gray-900">Settings</h2>
                <p className="mt-0.5 text-sm text-gray-500">Used for consults and no-shows from now on. Rows already written keep their amounts.</p>
            </div>
            <Notice tone="info">No GST or TDS is charged on doctor payouts for now. The GSTIN is only stored, to print on statements later.</Notice>
            {loading && !data && <LoadingBlock label="Loading settings" />}
            {error && !data && <ErrorState message={error} onRetry={refetch} />}
            {form && (
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Gateway charge (%)" htmlFor="gw-fee" error={err('gatewayFee')} hint="Of the card part. Wallet payments have none.">
                        <input id="gw-fee" inputMode="decimal" className={inputCls} value={form.gatewayFee} onChange={set('gatewayFee')} />
                    </Field>
                    <Field label="GST on the gateway charge (%)" htmlFor="gw-gst" error={err('gatewayGst')}>
                        <input id="gw-gst" inputMode="decimal" className={inputCls} value={form.gatewayGst} onChange={set('gatewayGst')} />
                    </Field>
                    <Field label="Penalty for the first no-shows (₹)" htmlFor="pen-first" error={err('penaltyFirst')}>
                        <input id="pen-first" inputMode="decimal" className={inputCls} value={form.penaltyFirst} onChange={set('penaltyFirst')} />
                    </Field>
                    <Field label="How many no-shows get the first penalty" htmlFor="pen-count" error={err('penaltyFirstCount')} hint="Per IST month">
                        <input id="pen-count" inputMode="numeric" className={inputCls} value={form.penaltyFirstCount} onChange={set('penaltyFirstCount')} />
                    </Field>
                    <Field label="Penalty after that (₹)" htmlFor="pen-later" error={err('penaltyLater')}>
                        <input id="pen-later" inputMode="decimal" className={inputCls} value={form.penaltyLater} onChange={set('penaltyLater')} />
                    </Field>
                    <Field label="Flag for removal after this many no-shows" htmlFor="pen-removal" error={err('removalAfter')} hint="In one IST month. The next one flags the doctor; removal is your call.">
                        <input id="pen-removal" inputMode="numeric" className={inputCls} value={form.removalAfter} onChange={set('removalAfter')} />
                    </Field>
                    <Field label="DocNow GSTIN (optional)" htmlFor="gstin" error={err('gstin')} hint="15 letters and digits">
                        <input id="gstin" maxLength={15} autoCapitalize="characters" className={inputCls} value={form.gstin} onChange={set('gstin')} />
                    </Field>
                </div>
            )}
            {form && <div className="flex justify-end"><Button onClick={save} loading={busy}>Save settings</Button></div>}
        </section>
    );
}
