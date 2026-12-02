'use client';
/**
 * P12 S2: medicine reminders for this prescription. The person turns them on or off and sees each
 * medicine's dose times and course. Reminders arrive as notifications in the DocNow app; the dose
 * times themselves are changed in the app (Profile › Notifications). The refill WhatsApp links
 * here with ?medicines=1.
 */
import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { consult, errorMessage, errorStatus } from '@/lib/consult/api';
import { UNSCHEDULED, courseLine, remindersStatus, slotsLine, type MedicineReminders } from '@/lib/consult/medicineReminders';

export function MedicineRemindersCard({ bookingId }: { bookingId: string }) {
    const [state, setState] = useState<MedicineReminders | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        consult.medicineReminders(bookingId)
            .then((r) => { if (live) setState(r); })
            .catch((e) => { if (live && errorStatus(e) !== 404) setLoadError(errorMessage(e, 'Could not load medicine reminders.')); });
        return () => { live = false; };
    }, [bookingId]);

    useEffect(() => {
        if (!state || typeof window === 'undefined') return;
        if (new URL(window.location.href).searchParams.get('medicines') === '1') document.getElementById('medicine-reminders')?.scrollIntoView({ block: 'center' });
    }, [state]);

    if (loadError) return <Card className="p-4"><p role="alert" className="text-sm text-danger-ink">{loadError}</p></Card>;
    if (!state || !state.medicines.length) return null;

    async function set(enabled: boolean) {
        setBusy(true);
        setError(null);
        try {
            setState(await consult.setMedicineReminders(bookingId, enabled));
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    const canTurnOn = !!state.endsOn && !state.ended;
    return (
        <Card id="medicine-reminders" className="scroll-mt-24 space-y-3 p-4" aria-label="Medicine reminders">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                        <BellRing className="h-4 w-4 text-primary" aria-hidden />
                        Medicine reminders {!state.enabled ? 'off' : state.medicineRemindersOn ? 'on' : 'paused'}
                    </p>
                    <p className="mt-0.5 text-sm text-ink-muted" data-testid="medicine-reminders-status">{remindersStatus(state)}</p>
                </div>
                {state.enabled ? (
                    <Button variant="outline" size="sm" loading={busy} onClick={() => void set(false)}>Turn off</Button>
                ) : canTurnOn ? (
                    <Button size="sm" loading={busy} onClick={() => void set(true)}>Remind me</Button>
                ) : null}
            </div>
            <ul className="space-y-2">
                {state.medicines.map((m) => (
                    <li key={m.index} className="rounded-xl bg-surface-subtle p-3 text-sm">
                        <p className="font-semibold text-ink">{m.title}{m.dose ? ` · ${m.dose}` : ''}</p>
                        {m.course ? (
                            <>
                                <p className="text-ink">{slotsLine(m.course.slots, state.times)}{m.food ? `, ${m.food.toLowerCase()}` : ''}</p>
                                <p className="text-ink-muted">{courseLine(m.course)}</p>
                            </>
                        ) : (
                            <p className="text-ink-muted">{UNSCHEDULED}</p>
                        )}
                    </li>
                ))}
            </ul>
            <p className="text-xs text-ink-subtle">Reminders come as notifications in the DocNow app on your phone. Change the times there, in Profile › Notifications.</p>
            {error && <p role="alert" className="text-sm font-semibold text-danger-ink">{error}</p>}
        </Card>
    );
}
