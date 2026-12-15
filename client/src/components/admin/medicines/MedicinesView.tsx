'use client';

/**
 * Admin Medicines (first step): prescriptions patients sent to get medicines from DocNow, and their
 * call-back requests. NEW ones are counted on the sidebar; the team calls the patient and moves each
 * request on. The full medicine shop comes later and grows out of this page.
 */
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { FileText, Loader2, PhoneCall, Pill, RefreshCw, Search } from 'lucide-react';
import api from '@/lib/api';
import { MEDICINE_SUMMARY_EVENT } from '@/hooks/useMedicineSummary';
import {
    ADMIN_STATUS,
    type AdminMedicineRequest,
    type MedicineRequestKind,
    type MedicineRequestStatus,
    type MedicineSummary,
} from '@/lib/medicines/types';
import { upperAmPm } from '@/utils/formatters';

const STATUSES: MedicineRequestStatus[] = ['NEW', 'CONTACTED', 'ORDERED', 'CLOSED'];
const TONE: Record<MedicineRequestStatus, string> = {
    NEW: 'bg-amber-100 text-amber-800',
    CONTACTED: 'bg-blue-100 text-blue-800',
    ORDERED: 'bg-green-100 text-green-800',
    CLOSED: 'bg-gray-100 text-gray-700',
};

type Pagination = { page: number; limit: number; total: number; totalPages: number };

const when = (iso: string) =>
    upperAmPm(new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }));

const errorText = (e: unknown, fallback: string) =>
    (e as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback;

export function MedicinesView() {
    const [status, setStatus] = useState<MedicineRequestStatus | ''>('NEW');
    const [kind, setKind] = useState<MedicineRequestKind | ''>('');
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(1);
    const [rows, setRows] = useState<AdminMedicineRequest[]>([]);
    const [pagination, setPagination] = useState<Pagination | null>(null);
    const [summary, setSummary] = useState<MedicineSummary | null>(null);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [saving, setSaving] = useState<string | null>(null);
    const [notes, setNotes] = useState<Record<string, string>>({});

    useEffect(() => {
        const t = setTimeout(() => {
            setQuery(search.trim());
            setPage(1);
        }, 400);
        return () => clearTimeout(t);
    }, [search]);

    const load = useCallback(async () => {
        setLoading(true);
        setFailed(false);
        try {
            const params: Record<string, string | number> = { page, limit: 20 };
            if (status) params.status = status;
            if (kind) params.kind = kind;
            if (query) params.search = query;
            const [list, sum] = await Promise.all([
                api.get<{ requests: AdminMedicineRequest[]; pagination: Pagination }>('/admin/medicines/requests', { params }),
                api.get<MedicineSummary>('/admin/medicines/summary'),
            ]);
            setRows(list.data.requests);
            setPagination(list.data.pagination);
            setSummary(sum.data);
        } catch {
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, [page, status, kind, query]);

    useEffect(() => {
        void load();
    }, [load]);

    async function save(r: AdminMedicineRequest, next: { status?: MedicineRequestStatus; adminNote?: string }) {
        setSaving(r.id);
        try {
            await api.put(`/admin/medicines/requests/${r.id}`, next);
            toast.success(next.status ? `Marked ${ADMIN_STATUS[next.status].toLowerCase()}` : 'Note saved');
            window.dispatchEvent(new Event(MEDICINE_SUMMARY_EVENT));
            await load();
        } catch (e) {
            toast.error(errorText(e, 'Could not save. Please try again.'));
        } finally {
            setSaving(null);
        }
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <h1 className="text-3xl font-semibold text-gray-900">Medicines</h1>
                    <p className="mt-1 text-gray-600">Prescriptions sent to order medicines, and call-back requests. Call the patient, then mark where it stands.</p>
                </div>
                <button
                    onClick={() => void load()}
                    className="flex items-center gap-2 self-start rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm transition-colors hover:bg-gray-50"
                >
                    <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                    Refresh
                </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="medicine-summary">
                <SummaryTile label="New requests" value={summary?.new} highlight />
                <SummaryTile label="New prescriptions" value={summary?.prescriptions} />
                <SummaryTile label="New call backs" value={summary?.callbacks} />
            </div>

            <div className="flex flex-col gap-3 rounded-xl border border-gray-100 bg-white p-4 shadow-sm md:flex-row">
                <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} aria-hidden />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search by name or mobile"
                        aria-label="Search medicine requests"
                        className="w-full rounded-lg border border-gray-300 py-2 pl-10 pr-4 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#4b2192]"
                    />
                </div>
                <select
                    value={status}
                    onChange={(e) => { setStatus(e.target.value as MedicineRequestStatus | ''); setPage(1); }}
                    aria-label="Filter by status"
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm md:w-44"
                >
                    <option value="">All statuses</option>
                    {STATUSES.map((s) => <option key={s} value={s}>{ADMIN_STATUS[s]}</option>)}
                </select>
                <select
                    value={kind}
                    onChange={(e) => { setKind(e.target.value as MedicineRequestKind | ''); setPage(1); }}
                    aria-label="Filter by type"
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm md:w-44"
                >
                    <option value="">Prescriptions and call backs</option>
                    <option value="PRESCRIPTION">Prescriptions</option>
                    <option value="CALLBACK">Call backs</option>
                </select>
            </div>

            {loading && rows.length === 0 ? (
                <div className="flex h-48 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#4b2192]" aria-label="Loading" /></div>
            ) : failed ? (
                <div className="rounded-xl border border-red-100 bg-red-50 p-6 text-sm text-red-800" role="alert">
                    Could not load medicine requests. <button className="font-semibold underline" onClick={() => void load()}>Try again</button>
                </div>
            ) : rows.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-gray-100 bg-white text-gray-500">
                    <Pill className="mb-3 h-10 w-10 text-gray-300" aria-hidden />
                    <p>{status === 'NEW' ? 'Nothing waiting. New prescriptions and call backs show here.' : 'No requests match.'}</p>
                </div>
            ) : (
                <ul className="space-y-3">
                    {rows.map((r) => (
                        <li key={r.id} className="rounded-xl border border-gray-100 bg-white p-4 shadow-sm" data-testid="medicine-request">
                            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        {r.kind === 'PRESCRIPTION' ? (
                                            <span className="inline-flex items-center gap-1 text-sm font-semibold text-gray-900"><FileText size={16} aria-hidden /> Prescription</span>
                                        ) : (
                                            <span className="inline-flex items-center gap-1 text-sm font-semibold text-gray-900"><PhoneCall size={16} aria-hidden /> Call back</span>
                                        )}
                                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${TONE[r.status]}`}>{ADMIN_STATUS[r.status]}</span>
                                        <span className="text-xs text-gray-500">{when(r.createdAt)}</span>
                                    </div>
                                    <p className="text-sm text-gray-900">
                                        {r.user.name || 'Unnamed'} · <a className="font-semibold text-[#4b2192] hover:underline" href={`tel:+91${r.mobile}`}>{r.mobile}</a>
                                    </p>
                                    {r.patient ? (
                                        <p className="text-sm text-gray-600">For {r.patient.name} ({r.patient.relation}, {r.patient.age} {r.patient.gender})</p>
                                    ) : null}
                                    {r.note ? <p className="whitespace-pre-wrap text-sm text-gray-700">“{r.note}”</p> : null}
                                    {r.files.length ? (
                                        <div className="flex flex-wrap gap-2 pt-1">
                                            {r.files.map((f, i) => (
                                                <a
                                                    key={f.id}
                                                    href={f.url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="inline-flex items-center gap-1 rounded-lg bg-purple-50 px-3 py-1.5 text-sm font-medium text-[#4b2192] hover:bg-purple-100"
                                                >
                                                    <FileText size={14} aria-hidden /> Page {i + 1}{f.mimeType === 'application/pdf' ? ' (PDF)' : ''}
                                                </a>
                                            ))}
                                        </div>
                                    ) : null}
                                    {r.handledBy && r.handledAt ? (
                                        <p className="text-xs text-gray-500">Last changed by {r.handledBy.name || 'admin'} · {when(r.handledAt)}</p>
                                    ) : null}
                                </div>

                                <div className="flex w-full flex-col gap-2 md:w-72">
                                    <label className="text-xs font-medium text-gray-500" htmlFor={`status-${r.id}`}>Status</label>
                                    <select
                                        id={`status-${r.id}`}
                                        value={r.status}
                                        disabled={saving === r.id}
                                        onChange={(e) => void save(r, { status: e.target.value as MedicineRequestStatus })}
                                        className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
                                    >
                                        {STATUSES.map((s) => <option key={s} value={s}>{ADMIN_STATUS[s]}</option>)}
                                    </select>
                                    <label className="text-xs font-medium text-gray-500" htmlFor={`note-${r.id}`}>Team note (patient doesn&apos;t see this)</label>
                                    <textarea
                                        id={`note-${r.id}`}
                                        rows={2}
                                        maxLength={1000}
                                        value={notes[r.id] ?? r.adminNote ?? ''}
                                        onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                                        className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                                    />
                                    {notes[r.id] !== undefined && notes[r.id] !== (r.adminNote ?? '') ? (
                                        <button
                                            disabled={saving === r.id}
                                            onClick={() => void save(r, { adminNote: notes[r.id] }).then(() => setNotes((n) => Object.fromEntries(Object.entries(n).filter(([k]) => k !== r.id))))}
                                            className="self-end rounded-lg bg-[#4b2192] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                                        >
                                            Save note
                                        </button>
                                    ) : null}
                                </div>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            {pagination && pagination.totalPages > 1 ? (
                <div className="flex items-center justify-between text-sm text-gray-600">
                    <span>Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)</span>
                    <div className="flex gap-2">
                        <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 disabled:opacity-50">Previous</button>
                        <button disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)} className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 disabled:opacity-50">Next</button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}

function SummaryTile({ label, value, highlight = false }: { label: string; value: number | undefined; highlight?: boolean }) {
    return (
        <div className={`rounded-xl border p-4 ${highlight && value ? 'border-amber-200 bg-amber-50' : 'border-gray-100 bg-white'}`}>
            <p className="text-sm text-gray-600">{label}</p>
            <p className="mt-1 text-2xl font-semibold text-gray-900">{value ?? '–'}</p>
        </div>
    );
}
