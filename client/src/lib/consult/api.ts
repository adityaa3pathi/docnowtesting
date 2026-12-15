/** One typed call per consultation route, so screens never write raw URLs. */
import type { AxiosResponse } from 'axios';
import api, { downloadAuthenticatedFile } from '@/lib/api';
import { CONSENT_VERSION, RECORD_SHARE_VERSION } from './consent';
import { recordServerDate } from './time';
import type { GuestInfo } from './guest';
import type { ChatApi, ChatMessage, ChatThread } from './chat';
import type { MedicineReminders } from './medicineReminders';
import type { AdminLedgerRow, AdminMonthStatement, AdminSettlement, ContractInput, ContractVersion, DoctorMonth, PayoutOverview, SettlementSettings } from './settlement';
import type {
    ConsultPromoQuote,
    AdminAppointment, AdminAppointmentDetail, AdminDoctor, DoctorChangeQueue, DoctorChangeRequest, DoctorChangeStatus, AttendanceReport, AvailabilityWindow, BookingView, CancelPreview, DoctorGender, CancelResult,
    CartAddResult, ConsultNote, ConsultRules, ConsultationStatus, CreateBookingResponse, DoctorConsultationPage,
    DoctorConsultationRecord, DoctorMe, DoctorProfileInput, DoctorPage, DoctorPublicProfile, DoctorSummary, JoinResponse, LeaveEntry,
    NoteInput, PolicyResponse, Prescription, PrescriptionInput, ReviewQueue, Slot, Specialty, VerifyResponse,
    PatientDocument, RecordSharing, SharedItemKind, SharedItemLink, SharedRecord,
    AdminAccountPerson, AdminPatientRecord, DoctorPatientDetail, DoctorPatientSummary,
    DoctorInstantState, InstantAvailability, InstantView,
    AdminInstantLive, AdminInstantOutcomes, AdminInstantRequestDetail, AdminPresenceHours, InstantOutcomeWindow,
    AdminReview, DoctorReviewPage, OwnReview, ReviewKind, ReviewModeration, ReviewPage, ReviewStatus,
    FreeFollowUp, StaffFollowUpQuery, Medicine, MedicineSet,
} from './types';

/** Reads the server's clock from every response, so hold countdowns do not depend on the device clock. */
function data<T>(res: AxiosResponse<T>): T {
    recordServerDate(res.headers?.date as string | undefined);
    return res.data;
}

/** The server's own message when there is one, otherwise a plain fallback. */
export function errorMessage(e: unknown, fallback = 'Something went wrong. Please try again.'): string {
    const err = e as { response?: { data?: { error?: string } }; isNetworkError?: boolean; message?: string };
    if (err?.response?.data?.error) return err.response.data.error;
    if (err?.isNetworkError) return 'We could not reach the server. Check your connection and try again.';
    return fallback;
}

export function errorStatus(e: unknown): number | undefined {
    return (e as { response?: { status?: number } })?.response?.status;
}

// ── Family member on the zero-login web room (no sign-in) ──

export const guest = {
    info: (token: string) => api.get<GuestInfo>(`/consult/guest/${encodeURIComponent(token)}`).then(data),
    /** `consent` is the NMC teleconsultation checkbox; the server refuses the join without it. */
    join: (token: string, consent: true) =>
        api.post<JoinResponse & { identity: string }>(`/consult/guest/${encodeURIComponent(token)}/join`, { consent, consentVersion: CONSENT_VERSION }).then(data),
    chat: (token: string): ChatApi => chatApi(`/consult/guest/${encodeURIComponent(token)}/chat`),
};

/** In-call chat routes have the same shape on every side; only the base path differs. */
function chatApi(path: string): ChatApi {
    return {
        read: (after) => api.get<ChatThread>(path, { params: { after } }).then(data),
        send: (body, clientId) => api.post<ChatMessage>(path, { body, clientId }).then(data),
    };
}

// ── Call failures, reported from the call screen ────────

export type CallEventName = 'connect_failed' | 'disconnected' | 'media_failed' | 'reconnected';

/** The LiveKit join token is the credential, so the zero-login family guest can report too. */
export const callEvents = {
    report: (token: string, event: CallEventName, reason?: string): Promise<void> =>
        api.post('/consult/call-events', { token, event, reason: reason?.slice(0, 200) }, {
            // Every status resolves: a 401 here must not trigger the shared refresh-or-redirect,
            // which would throw a guest out of the call. Callers still .catch(() => {}) for offline.
            validateStatus: () => true,
            timeout: 5_000,
        }).then(() => undefined),
};

// ── Patient ─────────────────────────────────────────────

export const consult = {
    specialties: () => api.get<Specialty[]>('/consult/specialties').then(data),
    doctors: (specialtyId?: string) =>
        api.get<DoctorSummary[]>('/consult/doctors', { params: specialtyId ? { specialtyId } : undefined }).then(data),
    /** One filtered, sorted page of the list; build `query` with directoryQuery(). */
    directory: (query: Record<string, string | number>) => api.get<DoctorPage>('/consult/doctors', { params: query }).then(data),
    doctor: (id: string) => api.get<DoctorPublicProfile>(`/consult/doctors/${id}`).then(data),
    slots: (doctorId: string) => api.get<Slot[]>(`/consult/doctors/${doctorId}/slots`).then(data),
    /** What a promo code takes off this slot's fee. Nothing is used up. */
    checkPromo: (code: string, slotId: string) => api.post<ConsultPromoQuote>('/consult/promos/check', { code, slotId }).then(data),
    /** Codes this patient can use with this doctor now. */
    promos: (doctorId: string) => api.get<ConsultPromoQuote[]>('/consult/promos', { params: { doctorId } }).then(data),
    createBooking: (body: { slotId: string; patientId: string; idempotencyKey: string; useWallet?: boolean; expectedWalletPaise?: number; promoCode?: string; expectedDiscountPaise?: number; shareRecord?: boolean; instantRequestId?: string; followUpOf?: string }) =>
        api.post<CreateBookingResponse>('/consult/bookings', {
            ...body,
            channel: 'web',
            ...(body.shareRecord !== undefined ? { shareConsentVersion: RECORD_SHARE_VERSION } : {}),
        }).then(data),
    /** "Let the doctor see my health record" on this booking, on or off. */
    setRecordSharing: (id: string, share: boolean) =>
        api.put<RecordSharing>(`/consult/bookings/${id}/record-sharing`, { share, consentVersion: RECORD_SHARE_VERSION, channel: 'web' }).then(data),
    bookings: () => api.get<BookingView[]>('/consult/bookings').then(data),
    /** P12 S2: this prescription's reminder schedule and whether this person gets the reminders. */
    medicineReminders: (id: string) => api.get<MedicineReminders>(`/consult/bookings/${id}/medicine-reminders`).then(data),
    setMedicineReminders: (id: string, enabled: boolean) => api.put<MedicineReminders>(`/consult/bookings/${id}/medicine-reminders`, { enabled }).then(data),
    booking: (id: string) => api.get<BookingView>(`/consult/bookings/${id}`, { timeout: 10_000 }).then(data),
    verify: (id: string, body: { razorpay_order_id?: string; razorpay_payment_id: string; razorpay_signature: string }) =>
        api.post<VerifyResponse>(`/consult/bookings/${id}/verify`, body).then(data),
    cancelPreview: (id: string) => api.get<CancelPreview>(`/consult/bookings/${id}/cancel-preview`).then(data),
    cancel: (id: string, reason?: string) => api.post<CancelResult>(`/consult/bookings/${id}/cancel`, { reason }).then(data),
    /** Moves the booking to another free time of the same doctor, within its rules. */
    changeTime: (id: string, newSlotId: string) => api.post<BookingView>(`/consult/bookings/${id}/change-time`, { newSlotId }).then(data),
    /** `consent` false: no tick shown, because sign-up consent covers this join (the server re-checks). */
    join: (id: string, consent: boolean) =>
        api.post<JoinResponse>(`/consult/bookings/${id}/join`, consent ? { consent, consentVersion: CONSENT_VERSION, channel: 'web' } : {}).then(data),
    chat: (id: string): ChatApi => chatApi(`/consult/bookings/${id}/chat`),
    prescription: (id: string) => api.get<Prescription>(`/consult/bookings/${id}/prescription`).then(data),
    downloadPrescription: (id: string) =>
        downloadAuthenticatedFile(`/consult/bookings/${id}/prescription.pdf`, 'docnow-prescription.pdf'),
    addTestsToCart: (id: string) => api.post<CartAddResult>(`/consult/bookings/${id}/recommended-tests/cart`).then(data),
    /** The doctor kept missing the free follow-up: the booker's query (once per visit). */
    raiseFollowUpQuery: (id: string, message: string) =>
        api.post<{ freeFollowUp: FreeFollowUp | null }>(`/consult/bookings/${id}/follow-up-query`, { message }).then(data),
    /** Rate the doctor: once, within 48 h of the end. */
    review: (id: string, body: { rating: number; text?: string }) => api.post<OwnReview>(`/consult/bookings/${id}/review`, body).then(data),
    doctorReviews: (doctorId: string, page = 1) => api.get<ReviewPage>(`/consult/doctors/${doctorId}/reviews`, { params: { page } }).then(data),
    appReviews: (page = 1) => api.get<ReviewPage>('/consult/app-reviews', { params: { page } }).then(data),
    myAppReview: () => api.get<{ review: OwnReview | null }>('/consult/app-review').then(data),
    saveAppReview: (body: { rating: number; text?: string }) =>
        api.put<{ review: OwnReview }>('/consult/app-review', body).then(data),
};

// ── Medical records vault (per person) ──────────────────

export const records = {
    list: (patientId: string) => api.get<{ documents: PatientDocument[]; max: number }>(`/consult/records/${patientId}/documents`).then(data),
    upload: (patientId: string, file: File) => {
        const form = new FormData();
        form.append('file', file, file.name);
        return api.post<PatientDocument>(`/consult/records/${patientId}/documents`, form, { timeout: 60_000 }).then(data);
    },
    remove: (id: string) => api.delete<{ id: string; removed: boolean }>(`/consult/records/documents/${id}`).then(data),
};

// ── Doctor ──────────────────────────────────────────────

/** Consult a Doc now (P10): the patient's side. */
export const instant = {
    availability: () => api.get<InstantAvailability>('/consult/instant/availability').then(data),
    active: () => api.get<{ request: InstantView | null }>('/consult/instant/active').then(data),
    start: (body: { patientId: string; reason: string; shareRecord?: boolean }) => api.post<InstantView>('/consult/instant', body).then(data),
    poll: (id: string) => api.get<InstantView>(`/consult/instant/${id}`, { timeout: 10_000 }).then(data),
    cancel: (id: string) => api.post<InstantView>(`/consult/instant/${id}/cancel`).then(data),
};

export const doctor = {
    me: () => api.get<DoctorMe>('/doctor/me').then(data),
    /** Saved medicine sets ("BP" = three medicines) for the prescription pad. */
    medicineSets: () => api.get<{ sets: MedicineSet[]; max: number }>('/doctor/me/medicine-sets').then(data),
    saveMedicineSet: (body: { name: string; medicines: Medicine[] }) => api.post<MedicineSet>('/doctor/me/medicine-sets', body).then(data),
    updateMedicineSet: (id: string, body: { name: string; medicines: Medicine[] }) => api.put<MedicineSet>(`/doctor/me/medicine-sets/${id}`, body).then(data),
    deleteMedicineSet: (id: string) => api.delete(`/doctor/me/medicine-sets/${id}`).then(data),
    /** Their own month (P13): rows, totals, paid or not. No DocNow margin. */
    earnings: (month: string) => api.get<DoctorMonth>('/doctor/me/earnings', { params: { month } }).then(data),
    /** Their own visible reviews, read-only. */
    reviews: (page = 1) => api.get<DoctorReviewPage>('/doctor/me/reviews', { params: { page } }).then(data),
    /** Instant consults: the online switch, the panel's check-in (also how a ring arrives), and answering a ring. */
    instantState: () => api.get<DoctorInstantState>('/doctor/me/instant').then(data),
    setOnline: (online: boolean) => api.put<DoctorInstantState>('/doctor/me/instant/online', { online }).then(data),
    checkIn: () => api.post<DoctorInstantState>('/doctor/me/instant/check-in', undefined, { timeout: 10_000 }).then(data),
    acceptInstant: (id: string) => api.post<DoctorInstantState>(`/doctor/me/instant/${id}/accept`).then(data),
    declineInstant: (id: string) => api.post<DoctorInstantState>(`/doctor/me/instant/${id}/decline`).then(data),
    register: (body: DoctorProfileInput) => api.post<DoctorMe>('/doctor/register', body).then(data),
    resubmit: (body: DoctorProfileInput) => api.post<DoctorMe>('/doctor/resubmit', body).then(data),
    /** Gender saves at once; bio, languages and experience come back as a pending `request` (null: nothing changed). */
    updateMe: (body: { gender?: DoctorGender; bio?: string; languages?: string[]; experienceYears?: number }) =>
        api.patch<{ doctor: DoctorMe; request: DoctorChangeRequest | null }>('/doctor/me', body).then(data),
    uploadPhoto: (photo: Blob) => {
        const form = new FormData();
        form.append('photo', photo, 'photo.jpg');
        return api.post<{ photoUrl: string }>('/doctor/me/photo', form).then(data);
    },
    /** New hours wait for a super admin. `request` is null when they match the live hours (nothing to approve). */
    setAvailability: (windows: AvailabilityWindow[], slotMinutes?: number) =>
        api.put<{ request: DoctorChangeRequest | null }>('/doctor/me/availability', { windows, slotMinutes }).then(data),
    withdrawChange: (id: string) => api.delete(`/doctor/me/changes/${id}`).then(data),
    leave: () => api.get<LeaveEntry[]>('/doctor/me/leave').then(data),
    addLeave: (body: { startsAt: string; endsAt: string; reason?: string }) =>
        api.post<{ leave: LeaveEntry; bookedConflicts: number }>('/doctor/me/leave', body).then(data),
    removeLeave: (id: string) => api.delete(`/doctor/me/leave/${id}`).then(data),
    /** `q` is part of the patient's name; `from` and `to` are IST days (YYYY-MM-DD), both included. */
    consultations: (scope: 'upcoming' | 'past', cursor?: string, filters: { q?: string; from?: string; to?: string } = {}) =>
        api.get<DoctorConsultationPage>('/doctor/me/consultations', {
            params: { scope, cursor, q: filters.q?.trim() || undefined, from: filters.from || undefined, to: filters.to || undefined },
        }).then(data),
    consultation: (id: string) => api.get<DoctorConsultationRecord>(`/doctor/me/consultations/${id}`).then(data),
    /** People this doctor saw or is booked to see, newest visit first; `q` is part of the name. */
    patients: (q?: string, page = 1) =>
        api.get<{ items: DoctorPatientSummary[]; nextPage: number | null }>('/doctor/me/patients', { params: { q: q?.trim() || undefined, page } }).then(data),
    /** This doctor's own visits with one patient. */
    patient: (id: string) => api.get<DoctorPatientDetail>(`/doctor/me/patients/${id}`).then(data),
    /** The patient's whole record, when they shared it for this booking. Every call is logged. */
    sharedRecord: (id: string) => api.get<SharedRecord>(`/doctor/me/consultations/${id}/record`).then(data),
    /** A short link to one file or report of the shared record; each open is logged. */
    openSharedItem: (id: string, kind: SharedItemKind, targetId: string) =>
        api.get<SharedItemLink>(`/doctor/me/consultations/${id}/record/${kind}/${targetId}`).then(data),
    join: (id: string) => api.post<JoinResponse>(`/doctor/me/consultations/${id}/join`).then(data),
    chat: (id: string): ChatApi => chatApi(`/doctor/me/consultations/${id}/chat`),
    end: (id: string) => api.post<{ status: ConsultationStatus }>(`/doctor/me/consultations/${id}/end`).then(data),
    saveNotes: (id: string, body: NoteInput) => api.put<ConsultNote>(`/doctor/me/consultations/${id}/notes`, body).then(data),
    issuePrescription: (id: string, body: PrescriptionInput) =>
        api.post<Prescription>(`/doctor/me/consultations/${id}/prescription`, body).then(data),
    reissuePrescription: (id: string, body: { reason: string; prescription: PrescriptionInput }) =>
        api.post<Prescription>(`/doctor/me/consultations/${id}/prescription/reissue`, body).then(data),
    downloadPrescription: (id: string) =>
        downloadAuthenticatedFile(`/doctor/me/consultations/${id}/prescription.pdf`, 'docnow-prescription.pdf'),
};

// ── Manager ─────────────────────────────────────────────

export const manager = {
    attendance: (range: { from: string; to: string }) =>
        api.get<AttendanceReport>('/manager/consult/attendance', { params: range }).then(data),
    downloadAttendanceCsv: (range: { from: string; to: string }) =>
        downloadAuthenticatedFile(`/manager/consult/attendance.csv?${new URLSearchParams(range)}`, `consult-no-shows-${range.from}-to-${range.to}.csv`),
    followUpQueries: (status: 'OPEN' | 'RESOLVED') =>
        api.get<{ items: StaffFollowUpQuery[]; openCount: number }>('/manager/consult/follow-up-queries', { params: { status } }).then(data),
    replyToFollowUpQuery: (id: string, body: { reply?: string; resolve?: boolean }) =>
        api.post<StaffFollowUpQuery>(`/manager/consult/follow-up-queries/${id}/reply`, body).then(data),
};

// ── Admin ───────────────────────────────────────────────

export const admin = {
    doctors: (status?: string) => api.get<AdminDoctor[]>('/admin/consult/doctors', { params: status ? { status } : undefined }).then(data),
    doctor: (id: string) => api.get<AdminDoctor>(`/admin/consult/doctors/${id}`).then(data),
    /** The photo is required: an admin-created doctor is live at once. */
    createDoctor: (body: DoctorProfileInput & { mobile: string; consultationFee: number; slotMinutes: number }, photo: Blob) => {
        const form = new FormData();
        form.append('data', JSON.stringify(body));
        form.append('photo', photo, 'photo.jpg');
        return api.post<AdminDoctor>('/admin/consult/doctors', form).then(data);
    },
    uploadDoctorPhoto: (id: string, photo: Blob) => {
        const form = new FormData();
        form.append('photo', photo, 'photo.jpg');
        return api.post<{ photoUrl: string }>(`/admin/consult/doctors/${id}/photo`, form).then(data);
    },
    updateDoctor: (id: string, body: Partial<DoctorProfileInput> & { consultationFee?: number; slotMinutes?: number }) =>
        api.patch<AdminDoctor>(`/admin/consult/doctors/${id}`, body).then(data),
    approve: (id: string) => api.post<AdminDoctor>(`/admin/consult/doctors/${id}/approve`).then(data),
    doctorChanges: (status: DoctorChangeStatus = 'PENDING') =>
        api.get<DoctorChangeQueue>('/admin/consult/doctor-changes', { params: { status } }).then(data),
    approveChange: (id: string) =>
        api.post<{ id: string; status: DoctorChangeStatus; bookedKeptOutsideHours: number }>(`/admin/consult/doctor-changes/${id}/approve`).then(data),
    rejectChange: (id: string, reason: string) =>
        api.post<{ id: string; status: DoctorChangeStatus }>(`/admin/consult/doctor-changes/${id}/reject`, { reason }).then(data),
    reject: (id: string, reason: string) => api.post<AdminDoctor>(`/admin/consult/doctors/${id}/reject`, { reason }).then(data),
    suspend: (id: string, reason: string) => api.post<AdminDoctor>(`/admin/consult/doctors/${id}/suspend`, { reason }).then(data),
    specialties: () => api.get<Specialty[]>('/admin/consult/specialties').then(data),
    createSpecialty: (body: { name: string; description?: string; isActive?: boolean }) =>
        api.post<Specialty>('/admin/consult/specialties', body).then(data),
    updateSpecialty: (id: string, body: { name?: string; description?: string; isActive?: boolean }) =>
        api.patch<Specialty>(`/admin/consult/specialties/${id}`, body).then(data),
    policy: () => api.get<PolicyResponse>('/admin/consult/policy').then(data),
    savePolicy: (rules: ConsultRules, reason: string) => api.put('/admin/consult/policy', { rules, reason }).then(data),
    review: () => api.get<ReviewQueue>('/admin/consult/review').then(data),
    resolve: (consultationId: string, action: 'confirm' | 'refund', reason: string) =>
        api.post<{ outcome: string }>(`/admin/consult/review/consultations/${consultationId}/resolve`, { action, reason }).then(data),
    retryRefund: (refundId: string, reason: string) =>
        api.post<{ outcome: string }>(`/admin/consult/review/refunds/${refundId}/retry`, { reason }).then(data),
    cancelConsultation: (consultationId: string, reason: string) =>
        api.post<CancelResult>(`/admin/consult/consultations/${consultationId}/cancel`, { reason }).then(data),
    appointments: (q: { date: string; status?: string; doctorId?: string }) =>
        api.get<{ date: string; items: AdminAppointment[] }>('/admin/consult/appointments', {
            params: { date: q.date, status: q.status || undefined, doctorId: q.doctorId || undefined },
        }).then(data),
    appointment: (id: string) => api.get<AdminAppointmentDetail>(`/admin/consult/appointments/${id}`).then(data),
    /** The people (self and family) on one account. */
    accountPeople: (userId: string) => api.get<AdminAccountPerson[]>(`/admin/consult/users/${userId}/people`).then(data),
    /** One person's whole health record. Every call writes an audit row. */
    patientRecord: (patientId: string) => api.get<AdminPatientRecord>(`/admin/consult/patients/${patientId}/record`).then(data),
    /** A short link to one file or report of that record; each open writes an audit row. */
    openPatientFile: (patientId: string, kind: SharedItemKind, targetId: string) =>
        api.get<SharedItemLink>(`/admin/consult/patients/${patientId}/record/${kind}/${targetId}`).then(data),
    reviews: (q: { kind: ReviewKind; status?: ReviewStatus | ''; rating?: number | ''; page?: number }) =>
        api.get<{ items: AdminReview[]; total: number; page: number; pageSize: number }>('/admin/consult/reviews', {
            params: { kind: q.kind, status: q.status || undefined, rating: q.rating || undefined, page: q.page ?? 1 },
        }).then(data),
    /** hide/unhide/delete need `reason`; redact needs `text` (may be empty) and `reason`; reply needs `text` (empty removes it). */
    moderateReview: (kind: ReviewKind, id: string, action: ReviewModeration, body: { reason?: string; text?: string | null }) =>
        api.post<AdminReview>(`/admin/consult/reviews/${kind}/${id}/${action}`, body).then(data),
    /** Online GPs with their state, and live instant requests (no patient details). */
    instantLive: () => api.get<AdminInstantLive>('/admin/consult/instant/live').then(data),
    /** One instant request with the patient and reason. Every call writes an audit row. */
    instantRequest: (id: string) => api.get<AdminInstantRequestDetail>(`/admin/consult/instant/requests/${id}`).then(data),
    instantOutcomes: (window: InstantOutcomeWindow) =>
        api.get<AdminInstantOutcomes>('/admin/consult/instant/outcomes', { params: { window } }).then(data),
    /** Doctor settlement (P13): one row per doctor for a month. */
    payouts: (month: string) => api.get<PayoutOverview>(`/admin/consult/settlement/months/${month}`).then(data),
    payoutMonth: (doctorId: string, month: string) =>
        api.get<AdminMonthStatement>(`/admin/consult/settlement/doctors/${doctorId}/months/${month}`).then(data),
    closePayoutMonth: (doctorId: string, month: string) =>
        api.post<AdminSettlement>(`/admin/consult/settlement/doctors/${doctorId}/months/${month}/close`).then(data),
    /** `paidOn` is the IST day of the bank transfer, YYYY-MM-DD. */
    markPayoutPaid: (doctorId: string, month: string, body: { reference: string; paidOn: string }) =>
        api.post<AdminSettlement>(`/admin/consult/settlement/doctors/${doctorId}/months/${month}/paid`, body).then(data),
    /** Signed: positive adds to the payout. One `requestId` per dialog, so a repeat writes one row. */
    addPayoutAdjustment: (doctorId: string, body: { amountPaise: number; reason: string; requestId: string }) =>
        api.post<AdminLedgerRow>(`/admin/consult/settlement/doctors/${doctorId}/adjustments`, body).then(data),
    contracts: (doctorId: string) =>
        api.get<{ contracts: ContractVersion[] }>(`/admin/consult/settlement/doctors/${doctorId}/contracts`).then(data),
    /** First contract: now, covering past unsettled consults. Later: from the 1st of next IST month. */
    setContract: (doctorId: string, body: ContractInput) =>
        api.put<ContractVersion>(`/admin/consult/settlement/doctors/${doctorId}/contract`, body).then(data),
    /** Fixes a typo in the contract in force; refused once one of its months is closed. */
    correctContract: (doctorId: string, body: ContractInput) =>
        api.put<{ contract: ContractVersion; repriced: number }>(`/admin/consult/settlement/doctors/${doctorId}/contract/current`, body).then(data),
    settlementSettings: () => api.get<SettlementSettings>('/admin/consult/settlement/settings').then(data),
    saveSettlementSettings: (body: SettlementSettings) => api.put<SettlementSettings>('/admin/consult/settlement/settings', body).then(data),
    /** Online hours per doctor per IST day; from/to are YYYY-MM-DD, inclusive. */
    presenceHours: (q: { from: string; to: string; doctorId?: string }) =>
        api.get<AdminPresenceHours>('/admin/consult/instant/presence', { params: { from: q.from, to: q.to, doctorId: q.doctorId || undefined } }).then(data),
};
