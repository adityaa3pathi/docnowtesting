'use client';
/**
 * Super admin › Feature flags. Each flag: ON (everyone) or OFF (super admins and testers only),
 * switched through a confirm dialog; testers added by phone; every change listed in the history.
 */
import { useCallback, useEffect, useState } from 'react';
import { History, Trash2, UserPlus } from 'lucide-react';
import { Badge, Button, Card, ErrorState, Input, Notice, Skeleton } from '@/components/ui';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { errorMessage } from '@/lib/consult/api';
import { FEATURE_LABEL, type FeatureKey } from '@/lib/features';
import { auditLine, featureAdmin, type AdminFlag, type FlagAuditRow } from '@/lib/featureAdmin';
import { useFeatures } from '@/contexts/FeaturesContext';
import { upperAmPm } from '@/utils/formatters';

const when = (iso: string) => upperAmPm(new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }));

type Pending = { key: FeatureKey; enabled: boolean } | null;

export function FeatureFlagsPanel() {
    const [flags, setFlags] = useState<AdminFlag[] | null>(null);
    const [audit, setAudit] = useState<FlagAuditRow[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [pending, setPending] = useState<Pending>(null);
    const [saving, setSaving] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const { refresh: refreshOwnFeatures } = useFeatures();

    const load = useCallback(async () => {
        setLoadError(null);
        try {
            const data = await featureAdmin.load();
            setFlags(data.flags);
            setAudit(data.audit);
        } catch (e) {
            setLoadError(errorMessage(e, 'Could not load the feature flags.'));
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    async function afterChange(next: AdminFlag[]) {
        setFlags(next);
        // History and this browser's own flags (header links) follow the change.
        await Promise.all([featureAdmin.load().then((d) => setAudit(d.audit)).catch(() => {}), refreshOwnFeatures()]);
    }

    async function confirmSwitch() {
        if (!pending) return;
        setSaving(true);
        setActionError(null);
        try {
            const res = await featureAdmin.setEnabled(pending.key, pending.enabled);
            await afterChange(res.flags);
            setPending(null);
        } catch (e) {
            setActionError(errorMessage(e, 'Could not switch the flag.'));
        } finally {
            setSaving(false);
        }
    }

    if (loadError) return <ErrorState message={loadError} onRetry={load} />;
    if (!flags) return <div className="space-y-4"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;

    return (
        <div className="space-y-6">
            <Notice tone="info" title="How flags work">
                OFF: the feature is hidden (its pages and API answer “not found”) for everyone except super admins and the testers listed.
                ON: everyone sees it. A change reaches every server within 30 seconds; no restart needed.
            </Notice>

            {flags.map((f) => (
                <FlagCard key={f.key} flag={f} onSwitch={(enabled) => { setActionError(null); setPending({ key: f.key, enabled }); }} onChanged={afterChange} />
            ))}

            <Card className="p-5">
                <h2 className="flex items-center gap-2 text-base font-bold text-gray-900"><History className="h-4 w-4" aria-hidden /> History</h2>
                {audit.length === 0 ? (
                    <p className="mt-3 text-sm text-gray-500">No changes yet.</p>
                ) : (
                    <ul className="mt-3 divide-y divide-gray-100" data-testid="flag-audit">
                        {audit.map((r) => (
                            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                                <span><span className="font-semibold text-gray-900">{FEATURE_LABEL[r.flagKey as FeatureKey]?.title ?? r.flagKey}</span> · {auditLine(r)}</span>
                                <span className="text-xs text-gray-500">{r.actor.name ?? 'Super admin'} · {when(r.createdAt)}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </Card>

            <Dialog open={!!pending} onOpenChange={(open) => { if (!open && !saving) setPending(null); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>
                            {pending?.enabled ? 'Switch ON for everyone?' : 'Switch OFF?'} {pending ? FEATURE_LABEL[pending.key].title : ''}
                        </DialogTitle>
                        <DialogDescription>
                            {pending?.enabled
                                ? 'Every visitor and app user will see this feature within 30 seconds, and its reminders and messages start going to everyone.'
                                : 'Within 30 seconds the feature disappears for everyone except super admins and testers. Its messages then go to testers only. Bookings and payments already made are still settled.'}
                        </DialogDescription>
                    </DialogHeader>
                    {actionError && <Notice tone="danger">{actionError}</Notice>}
                    <div className="mt-2 flex justify-end gap-2">
                        <Button variant="outline" onClick={() => setPending(null)} disabled={saving}>Cancel</Button>
                        <Button onClick={confirmSwitch} disabled={saving} data-testid="flag-confirm">
                            {saving ? 'Saving…' : pending?.enabled ? 'Switch ON' : 'Switch OFF'}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function FlagCard({ flag, onSwitch, onChanged }: { flag: AdminFlag; onSwitch: (enabled: boolean) => void; onChanged: (flags: AdminFlag[]) => Promise<void> }) {
    const [mobile, setMobile] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const label = FEATURE_LABEL[flag.key];

    async function add(e: React.FormEvent) {
        e.preventDefault();
        if (!mobile.trim()) return;
        setBusy(true);
        setError(null);
        try {
            const res = await featureAdmin.addTester(flag.key, mobile);
            setMobile('');
            await onChanged(res.flags);
        } catch (err) {
            setError(errorMessage(err, 'Could not add the tester.'));
        } finally {
            setBusy(false);
        }
    }

    async function remove(userId: string) {
        setBusy(true);
        setError(null);
        try {
            await onChanged((await featureAdmin.removeTester(flag.key, userId)).flags);
        } catch (err) {
            setError(errorMessage(err, 'Could not remove the tester.'));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card className="p-5" data-testid={`flag-${flag.key}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="max-w-xl">
                    <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
                        {label.title}
                        <Badge tone={flag.enabled ? 'success' : 'warning'}>{flag.enabled ? 'ON · everyone' : 'OFF · testers only'}</Badge>
                    </h2>
                    <p className="mt-1 text-sm text-gray-500">{label.body}</p>
                    {flag.updatedAt && (
                        <p className="mt-1 text-xs text-gray-400">Last changed {when(flag.updatedAt)}{flag.updatedBy?.name ? ` by ${flag.updatedBy.name}` : ''}</p>
                    )}
                </div>
                <Button
                    variant={flag.enabled ? 'outline' : 'primary'}
                    onClick={() => onSwitch(!flag.enabled)}
                    data-testid={`flag-switch-${flag.key}`}
                >
                    {flag.enabled ? 'Switch OFF' : 'Switch ON'}
                </Button>
            </div>

            <div className="mt-5 border-t border-gray-100 pt-4">
                <h3 className="text-sm font-bold text-gray-900">Testers ({flag.testers.length})</h3>
                <p className="text-xs text-gray-500">Super admins always see every feature. Add a doctor’s account too if testers will book with them.</p>
                {flag.testers.length > 0 && (
                    <ul className="mt-3 divide-y divide-gray-100">
                        {flag.testers.map((t) => (
                            <li key={t.userId} className="flex items-center justify-between gap-2 py-2 text-sm">
                                <span><span className="font-semibold text-gray-900">{t.name ?? 'No name'}</span> · {t.mobile} {t.role !== 'USER' && <Badge>{t.role}</Badge>}</span>
                                <button
                                    type="button"
                                    onClick={() => remove(t.userId)}
                                    disabled={busy}
                                    aria-label={`Remove ${t.name ?? t.mobile}`}
                                    className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                                >
                                    <Trash2 className="h-4 w-4" aria-hidden />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                <form onSubmit={add} className="mt-3 flex gap-2">
                    <Input
                        value={mobile}
                        onChange={(e) => setMobile(e.target.value)}
                        placeholder="Mobile number of a DocNow account"
                        inputMode="tel"
                        aria-label={`Add a ${label.title} tester by mobile number`}
                        className="max-w-xs"
                    />
                    <Button type="submit" disabled={busy || !mobile.trim()}>
                        <UserPlus className="h-4 w-4" aria-hidden /> Add
                    </Button>
                </form>
                {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
            </div>
        </Card>
    );
}
