'use client';
import { useState } from 'react';
import Link from 'next/link';
import { CHANGE_KIND_LABEL } from '@/lib/consult/changes';
import { DoctorPhotoUpload } from '@/components/doctor/DoctorPhotoUpload';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui';
import { Badge } from '@/components/consult/Badge';
import { ReasonDialog } from '@/components/consult/ReasonDialog';
import { ErrorState, LoadingBlock } from '@/components/consult/States';
import { useApi } from '@/hooks/useApi';
import { admin, errorMessage } from '@/lib/consult/api';
import { formatRupees } from '@/lib/consult/format';
import { doctorStatusInfo } from '@/lib/consult/status';
import { Field, SLOT_OPTIONS, inputCls } from './shared';

type Dialog = 'reject' | 'suspend' | null;

export function DoctorDetail({ id }: { id: string }) {
    const { data: doc, error, loading, refetch, setData } = useApi(() => admin.doctor(id), [id]);
    const [fee, setFee] = useState<string | null>(null);
    const [slot, setSlot] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [busy, setBusy] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);
    const [dialog, setDialog] = useState<Dialog>(null);

    if (loading && !doc) return <LoadingBlock label="Loading doctor" />;
    if (error && !doc) return <ErrorState message={error} onRetry={refetch} />;
    if (!doc) return null;

    const feeText = fee ?? String(doc.consultationFee || '');
    const slotValue = slot ?? doc.slotMinutes;
    const feeNum = Number(feeText);
    const feeValid = feeText !== '' && Number.isFinite(feeNum) && feeNum > 0;
    const dirty = feeNum !== doc.consultationFee || slotValue !== doc.slotMinutes;
    const info = doctorStatusInfo(doc.status);
    const hasFee = doc.consultationFee > 0 && !dirty;

    async function save() {
        setSaving(true);
        setFormError(null);
        try {
            const next = await admin.updateDoctor(id, { consultationFee: feeNum, slotMinutes: slotValue });
            setData((prev) => (prev ? { ...prev, ...next, specialty: next.specialty ?? prev.specialty } : next));
            setFee(null);
            setSlot(null);
            toast.success('Saved');
        } catch (e) {
            setFormError(errorMessage(e));
        } finally {
            setSaving(false);
        }
    }

    async function approve() {
        setBusy(true);
        setFormError(null);
        try {
            const next = await admin.approve(id);
            setData((prev) => (prev ? { ...prev, ...next, specialty: next.specialty ?? prev.specialty } : next));
            toast.success('Doctor approved');
        } catch (e) {
            setFormError(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    const canApprove = doc.status !== 'APPROVED' && hasFee && !!doc.photoUrl;

    return (
        <div className="space-y-6">
            <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-8">
                <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-xl font-bold text-gray-900">{doc.displayName}</h2>
                    <Badge tone={info.tone}>{info.label}</Badge>
                </div>
                <p className="mt-1 text-sm text-gray-500">{doc.specialty?.name ?? 'General'} · {doc.qualification} · {doc.experienceYears} years</p>
                {!!doc.pendingChanges?.length && (
                    <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                        {doc.pendingChanges.map((c) => CHANGE_KIND_LABEL[c.kind].toLowerCase()).join(' and ').replace(/^./, (m) => m.toUpperCase())} waiting for approval.{' '}
                        <Link href="/super-admin/consult-changes" className="font-semibold underline">Review it</Link>
                    </p>
                )}
                <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                    <div><dt className="text-gray-500">Registration</dt><dd className="font-medium">{doc.registrationNumber} ({doc.registrationCouncil})</dd></div>
                    <div><dt className="text-gray-500">Mobile</dt><dd className="font-medium">{doc.user?.mobile ?? 'Not shown'}</dd></div>
                    <div><dt className="text-gray-500">Languages</dt><dd className="font-medium">{doc.languages.join(', ')}</dd></div>
                    <div><dt className="text-gray-500">Gender</dt><dd className="font-medium">{doc.gender ?? 'Not given'}</dd></div>
                    <div className="sm:col-span-2">
                        <dt className="text-gray-500">Photo</dt>
                        {!doc.photoUrl && (
                            <dd className="mt-1 font-medium text-danger">
                                {doc.status === 'APPROVED' ? 'No photo. Patients see initials instead.' : 'Not uploaded. Needed before approval.'}
                            </dd>
                        )}
                        <dd className="mt-2">
                            <DoctorPhotoUpload
                                name={doc.displayName} photoUrl={doc.photoUrl}
                                upload={(photo) => admin.uploadDoctorPhoto(id, photo)}
                                hint="A clear, recent photo of the doctor’s face. Patients see it when booking."
                                onUploaded={(photoUrl) => { setData((prev) => (prev ? { ...prev, photoUrl } : prev)); toast.success('Photo saved'); }}
                            />
                        </dd>
                    </div>
                    <div><dt className="text-gray-500">Current fee</dt><dd className="font-medium">{doc.consultationFee > 0 ? formatRupees(doc.consultationFee) : 'Not set'}</dd></div>
                </dl>
                {doc.statusReason && (
                    <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900"><span className="font-semibold">Reason: </span>{doc.statusReason}</p>
                )}
            </section>

            <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-8" aria-labelledby="fee-h">
                <h2 id="fee-h" className="mb-4 text-lg font-semibold text-gray-900">Fee and slot length</h2>
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Consultation fee (rupees)" htmlFor="fee" error={fee !== null && !feeValid ? 'Fee must be more than zero' : undefined}>
                        <input id="fee" type="number" min={1} step="any" value={feeText} onChange={(e) => setFee(e.target.value)} className={inputCls} />
                    </Field>
                    <Field label="Slot length" htmlFor="slot">
                        <select id="slot" value={slotValue} onChange={(e) => setSlot(Number(e.target.value))} className={inputCls}>
                            {SLOT_OPTIONS.map((m) => <option key={m} value={m}>{m} minutes</option>)}
                        </select>
                    </Field>
                </div>
                <div className="mt-4"><Button onClick={save} disabled={!dirty || !feeValid || saving}>{saving ? 'Saving...' : 'Save changes'}</Button></div>
            </section>

            <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:px-8" aria-labelledby="payout-h">
                <div>
                    <h2 id="payout-h" className="text-lg font-semibold text-gray-900">Payouts and contract</h2>
                    <p className="text-sm text-gray-500">Pay terms, monthly statements, closing months and transfers.</p>
                </div>
                <Link href={`/super-admin/consult-payouts/${id}`} className="rounded-lg border border-border-strong px-3 py-2 text-sm font-medium text-ink hover:bg-surface-subtle">Open Doctor Payouts</Link>
            </section>
            <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-8" aria-labelledby="status-h">
                <h2 id="status-h" className="mb-3 text-lg font-semibold text-gray-900">Approval</h2>
                {!hasFee && doc.status !== 'APPROVED' && (
                    <p className="mb-3 text-sm text-gray-600">Set and save a fee above zero before approving.</p>
                )}
                {!doc.photoUrl && doc.status !== 'APPROVED' && (
                    <p className="mb-3 text-sm text-gray-600">Add the doctor’s photo above before approving.</p>
                )}
                <div className="flex flex-wrap gap-2">
                    {doc.status !== 'APPROVED' && <Button onClick={approve} disabled={!canApprove || busy}>Approve</Button>}
                    {(doc.status === 'PENDING') && <Button variant="outline" onClick={() => setDialog('reject')} disabled={busy}>Reject</Button>}
                    {doc.status === 'APPROVED' && <Button variant="outline" onClick={() => setDialog('suspend')} disabled={busy}>Suspend</Button>}
                </div>
                {formError && <p role="alert" className="mt-3 text-sm font-semibold text-red-600">{formError}</p>}
            </section>

            <ReasonDialog
                open={dialog === 'reject'} title="Reject this doctor" description="The doctor will see this reason." confirmLabel="Reject" destructive
                onClose={() => setDialog(null)} onConfirm={async (r) => {
                    const next = await admin.reject(id, r);
                    setData((prev) => (prev ? { ...prev, ...next, specialty: next.specialty ?? prev.specialty } : next));
                    toast.success('Doctor rejected');
                }}
            />
            <ReasonDialog
                open={dialog === 'suspend'} title="Suspend this doctor" description="Patients will no longer be able to book them." confirmLabel="Suspend" destructive
                onClose={() => setDialog(null)} onConfirm={async (r) => {
                    const next = await admin.suspend(id, r);
                    setData((prev) => (prev ? { ...prev, ...next, specialty: next.specialty ?? prev.specialty } : next));
                    toast.success('Doctor suspended');
                }}
            />
        </div>
    );
}
