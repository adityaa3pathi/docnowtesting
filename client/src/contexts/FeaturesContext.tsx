'use client';
/**
 * Feature flags in the browser. Starts from the server's public answer (so a flag that is on for
 * everyone renders without a flash) and asks /api/features again whenever the signed-in account
 * changes, which reveals the feature to testers and super admins.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import api from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { ALL_OFF, parseFeatures, type FeatureKey, type Features } from '@/lib/features';

type Ctx = { features: Features; loaded: boolean; refresh: () => Promise<void> };

const FeaturesContext = createContext<Ctx>({ features: ALL_OFF, loaded: false, refresh: async () => {} });

export function FeaturesProvider({ initial = ALL_OFF, children }: { initial?: Features; children: ReactNode }) {
    const { user, isInitialized } = useAuth();
    const [features, setFeatures] = useState<Features>(initial);
    const [loaded, setLoaded] = useState(false);
    const userId = user?.id ?? null;

    // Sign-in/out fires a new request each time; only the newest answer may land, so a slow reply
    // for the previous account never shows (or hides) its features to the next.
    const latest = useRef(0);
    const refresh = useCallback(async () => {
        const mine = ++latest.current;
        try {
            const res = await api.get('/features');
            if (mine === latest.current) setFeatures(parseFeatures(res.data));
        } catch {
            // Keep what we have: the server's public answer is still right for a logged-out view.
        } finally {
            if (mine === latest.current) setLoaded(true);
        }
    }, []);

    useEffect(() => {
        if (!isInitialized) return;
        void refresh();
    }, [isInitialized, userId, refresh]);

    return <FeaturesContext.Provider value={{ features, loaded, refresh }}>{children}</FeaturesContext.Provider>;
}

export function useFeatures() {
    return useContext(FeaturesContext);
}

export function useFeature(key: FeatureKey): boolean {
    return useContext(FeaturesContext).features[key];
}

/** Renders children only while the feature is on for this visitor. */
export function FeatureGate({ feature, children, fallback = null }: { feature: FeatureKey; children: ReactNode; fallback?: ReactNode }) {
    return <>{useFeature(feature) ? children : fallback}</>;
}
