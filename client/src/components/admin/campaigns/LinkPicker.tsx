'use client';
/**
 * P14: where a tap on the push opens. Only the server's allow-list: a fixed screen, or a test or
 * package on sale (searched in the catalog). Never free text.
 */
import { useEffect, useState } from 'react';
import { inputCls } from '@/components/admin/consult/shared';
import { campaigns } from '@/lib/campaigns/api';
import { linkLabel } from '@/lib/campaigns/format';
import type { CatalogPick } from '@/lib/campaigns/types';

type Mode = 'fixed' | 'tests' | 'packages';

export function LinkPicker({ value, onChange, fixed, disabled }: {
    value: string;
    onChange: (link: string) => void;
    fixed: Record<string, string>;
    disabled?: boolean;
}) {
    const initialMode: Mode = value.startsWith('packages/') ? 'packages' : value.startsWith('tests/') ? 'tests' : 'fixed';
    const [mode, setMode] = useState<Mode>(initialMode);
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<CatalogPick[]>([]);
    const [searching, setSearching] = useState(false);
    const [picked, setPicked] = useState<string | undefined>();

    useEffect(() => {
        if (mode === 'fixed' || query.trim().length < 2) { setResults([]); setSearching(false); return; }
        let live = true;
        const t = setTimeout(async () => {
            setSearching(true);
            try {
                const items = await campaigns.searchCatalog(query.trim(), mode);
                // A package must use a package link and the other way round (the server checks too).
                if (live) setResults(items.filter((i) => (mode === 'packages') === (i.type === 'PACKAGE')));
            } catch {
                if (live) setResults([]);
            } finally {
                if (live) setSearching(false);
            }
        }, 300);
        return () => { live = false; clearTimeout(t); setSearching(false); };
    }, [query, mode]);

    const selectValue = mode === 'fixed' ? (value in fixed ? value : 'home') : `@${mode}`;

    return (
        <div className="space-y-2">
            <select id="campaign-link" className={inputCls} value={selectValue} disabled={disabled}
                onChange={(e) => {
                    const v = e.target.value;
                    if (v === '@tests' || v === '@packages') { setMode(v.slice(1) as Mode); setQuery(''); return; }
                    setMode('fixed');
                    onChange(v);
                }}>
                {Object.entries(fixed).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                <option value="@tests">A test…</option>
                <option value="@packages">A package…</option>
            </select>
            {mode !== 'fixed' && (
                <div className="space-y-1">
                    <input id="campaign-link-search" className={inputCls} placeholder={mode === 'packages' ? 'Search packages' : 'Search tests'} value={query}
                        onChange={(e) => setQuery(e.target.value)} disabled={disabled} aria-label={mode === 'packages' ? 'Search packages' : 'Search tests'} />
                    {searching && <p className="text-xs text-ink-muted">Searching…</p>}
                    {results.length > 0 && (
                        <ul className="max-h-48 overflow-y-auto rounded-lg border border-border bg-surface" role="listbox" aria-label="Catalog results">
                            {results.map((r) => (
                                <li key={r.partnerCode}>
                                    <button type="button" role="option" aria-selected={value === `${mode}/${r.partnerCode}`}
                                        className="w-full px-3 py-2 text-left text-sm hover:bg-surface-subtle"
                                        onClick={() => { onChange(`${mode}/${r.partnerCode}`); setPicked(r.name); setQuery(''); }}>
                                        {r.name} <span className="text-xs text-ink-muted">{r.partnerCode}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {!searching && query.trim().length >= 2 && results.length === 0 && <p className="text-xs text-ink-muted">Nothing on sale matches.</p>}
                </div>
            )}
            <p className="text-xs text-ink-muted">
                Opens: <span className="font-medium text-ink">{linkLabel(value, fixed, picked)}</span>
                {mode !== 'fixed' && !value.startsWith(`${mode}/`) && <span className="text-warning-ink"> · search and pick one to change it</span>}
            </p>
        </div>
    );
}
