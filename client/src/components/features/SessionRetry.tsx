'use client';
/**
 * Shown by FeatureRoute when the access cookie lapsed: renews the session (the API client refreshes
 * on the 401) and re-renders on the server, which now answers for the signed-in account. No session:
 * the same "not found" a visitor without access gets.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import api from '@/lib/api';

export function NotFoundView() {
    return (
        <main className="flex min-h-[60vh] items-center justify-center px-4 text-center">
            <div>
                <h1 className="text-2xl font-black text-gray-900">404</h1>
                <p className="mt-2 text-sm font-medium text-gray-500">This page could not be found.</p>
            </div>
        </main>
    );
}

export function SessionRetry() {
    const router = useRouter();
    const [failed, setFailed] = useState(false);
    const tried = useRef(false);

    useEffect(() => {
        if (tried.current) return;
        tried.current = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        api.get('/auth/me', { skipLoginRedirect: true })
            .then(() => {
                router.refresh();
                // Still here after the server answered: it had no answer for us either.
                timer = setTimeout(() => setFailed(true), 5000);
            })
            .catch(() => setFailed(true));
        return () => clearTimeout(timer);
    }, [router]);

    if (failed) return <NotFoundView />;
    return <main className="min-h-[60vh]" aria-busy="true" />;
}
