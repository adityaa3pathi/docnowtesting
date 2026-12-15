import { useEffect, useState } from 'react';
import api from '@/lib/api';
import type { MedicineSummary } from '@/lib/medicines/types';

const POLL_MS = 60_000;
/** Lets the Medicines page tell the sidebar to re-count at once after a status change. */
export const MEDICINE_SUMMARY_EVENT = 'docnow:medicine-summary';

/** Waiting medicine requests for the admin sidebar badge; re-read every minute and on demand. */
export function useMedicineSummary(enabled: boolean): MedicineSummary | null {
    const [summary, setSummary] = useState<MedicineSummary | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let alive = true;
        const load = () =>
            api
                .get<MedicineSummary>('/admin/medicines/summary')
                .then((r) => alive && setSummary(r.data))
                .catch(() => {});
        void load();
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') void load();
        }, POLL_MS);
        window.addEventListener(MEDICINE_SUMMARY_EVENT, load);
        return () => {
            alive = false;
            clearInterval(timer);
            window.removeEventListener(MEDICINE_SUMMARY_EVENT, load);
        };
    }, [enabled]);
    return summary;
}
