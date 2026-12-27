import type { RecordVitals } from '@/lib/vitals';

export type ConsultationStatus =
    | 'PENDING_PAYMENT' | 'CONFIRMED' | 'RESCHEDULED' | 'WAITING' | 'IN_PROGRESS' | 'COMPLETED'
    | 'CANCELLED' | 'NO_SHOW_PATIENT' | 'NO_SHOW_DOCTOR' | 'EXPIRED' | 'REFUNDED';

export type DoctorStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';

export type ConsultationType = 'VIDEO' | 'AUDIO' | 'CHAT';

export interface Specialty {
    id: string;
    name: string;
    slug: string;
    description?: string | null;
    isActive: boolean;
}

export interface DoctorSummary {
    id: string;
    displayName: string;
    photoUrl: string | null;
    qualification: string;
    experienceYears: number;
    languages: string[];
    bio: string | null;
    /** Rupees, not paise. */
    consultationFee: number;
    slotMinutes: number;
    specialty: { id: string; name: string; slug: string };
    /** Given at onboarding; older profiles may not have it yet. */
    gender?: DoctorGender | null;
    /** Earliest bookable time (list endpoint only); null when nothing is open. */
    nextSlotAt?: string | null;
    /** Online in the doctor panel and free for a Consult a Doc now call (list endpoint only). */
    onlineNow?: boolean;
    /** Average of visible reviews; null until the doctor has 3 (older servers leave it out). */
    rating?: RatingSummary | null;
}

// ── Reviews (P11) ──────────────────────────────────────

export interface RatingSummary {
    /** One decimal, 1 to 5. */
    average: number;
    count: number;
}

export type ReviewStatus = 'VISIBLE' | 'HIDDEN' | 'DELETED';

/** A review as anyone sees it: never the author's name. */
export interface PublicReview {
    id: string;
    rating: number;
    text: string | null;
    /** The Indian calendar day (YYYY-MM-DD) only: a time of day could say which consultation it was. */
    createdOn: string;
    /** DocNow took personal details out of the text. */
    editedByDocNow: boolean;
    reply: { text: string; at: string | null } | null;
}

/** The author's own review adds whether DocNow took it down. */
export interface OwnReview extends PublicReview {
    status: ReviewStatus;
}

export interface ReviewPage {
    items: PublicReview[];
    total: number;
    page: number;
    pageSize: number;
    rating: RatingSummary | null;
}

/** The doctor panel's own reviews: the average even below 3, and whether it is public yet. */
export interface DoctorReviewPage extends Omit<ReviewPage, 'rating'> {
    average: number | null;
    shownPublicly: boolean;
    minCountToShow: number;
}

/** The review block on a booking (booker or accepted family member). */
export interface BookingReviewState {
    review: OwnReview | null;
    canReview: boolean;
    /** 48 h after the consultation ended; null before it ends. */
    closesAt: string | null;
}

export type ReviewKind = 'doctor' | 'app';
export type ReviewModeration = 'hide' | 'unhide' | 'delete' | 'redact' | 'reply';

export interface AdminReview {
    id: string;
    kind: ReviewKind;
    rating: number;
    text: string | null;
    status: ReviewStatus;
    createdAt: string;
    updatedAt: string;
    redactedAt: string | null;
    replyText: string | null;
    repliedAt: string | null;
    author: { id: string; name: string | null; mobile: string };
    /** Doctor reviews only. */
    consultationId?: string;
    consultationStartsAt?: string;
    patientName?: string;
    doctor?: { id: string; displayName: string };
}

/** One page of the doctor list (`GET /consult/doctors?page=`). */
export interface DoctorPage {
    items: DoctorSummary[];
    total: number;
    page: number;
    pageSize: number;
    /** Languages offered in the chosen specialty, most common first. */
    languages: string[];
    /** The only specialty whose doctors can be Online now (General Physician); null if missing. */
    onlineSpecialtyId: string | null;
}

export interface DoctorPublicProfile extends DoctorSummary {
    registrationNumber: string;
    registrationCouncil: string;
}

export interface Slot {
    id: string;
    startsAt: string;
    endsAt: string;
}

export interface CreateBookingResponse {
    consultationId: string;
    status: ConsultationStatus;
    razorpayOrderId: string | null;
    /** Paise, what Razorpay collects: the fee less the wallet part. 0 when the wallet paid it all. */
    amountPaise: number;
    /** Paise. Older servers leave these out (then the fee is amountPaise and nothing came from the wallet). */
    feePaise?: number;
    walletPaise?: number;
    /** Paise taken off by a promo code, and the code (older servers leave these out). */
    discountPaise?: number;
    promoCode?: string | null;
    currency: string;
    keyId: string | null;
    holdExpiresAt: string;
}

export interface BookingView extends CreateBookingResponse {
    /** Consent ticked at sign-up covers this join (own consultation, current wording). */
    consentOnFile?: boolean;
    /** Set when the visit was booked for this user by family; `pending` until they accept (no clinical details, no chat). */
    familyAccess?: 'linked' | 'pending';
    startsAt: string;
    endsAt: string;
    doctorId: string;
    doctorName: string;
    specialty: string;
    patientId: string;
    patientName: string;
    paymentCaptured: boolean;
    underStaffCheck: boolean;
    refundPaise: number;
    /** The part of refundPaise that goes back to the DocNow wallet; the rest goes to the card/UPI. */
    walletRefundPaise?: number;
    refundStatus: 'PENDING' | 'PROCESSED' | 'FAILED' | null;
    type: ConsultationType;
    /** "Consult a Doc now": started at once; no time changes, full refund until the doctor joins. */
    isInstant?: boolean;
    hasPrescription: boolean;
    /** The booker's own bookings: whether the time can be changed now (older servers leave it out). */
    selfReschedule?: SelfReschedule;
    /** Whether the doctor may see the patient's whole DocNow record (detail view; older servers leave it out). */
    recordSharing?: RecordSharing;
    /** Rating the doctor after the visit (detail view; not for a pending family link). */
    review?: BookingReviewState;
    /** P12: the follow-up the doctor asked for, once the visit is completed (detail view). */
    followUp?: BookingFollowUp | null;
    /** A free follow-up of an earlier visit (`followUpOfId`), to start before `followUpUntil`. */
    isFollowUp?: boolean;
    followUpOfId?: string | null;
    followUpUntil?: string | null;
    /** The booker's free follow-up for this visit (or the visit this follows up); detail view only. */
    freeFollowUp?: FreeFollowUp | null;
}

export interface FollowUpQuery {
    status: 'OPEN' | 'RESOLVED';
    message: string;
    reply: string | null;
    createdAt: string;
    repliedAt: string | null;
    resolvedAt: string | null;
}

/**
 * The free follow-up: one free visit with the same doctor within 7 days; if the doctor misses it,
 * one free rebook within 30 days; if the doctor misses that too (or 30 days pass), a query.
 */
export type FreeFollowUp = { visitId: string; doctorId: string; patientId: string } & (
    | { state: 'AVAILABLE'; kind: 'FREE' | 'REBOOK'; until: string; untilAt: string; doctorMissedAt: string | null }
    | { state: 'BOOKED'; kind: 'FREE' | 'REBOOK'; booked: { consultationId: string; startsAt: string } }
    | { state: 'USED'; consultationId: string }
    | { state: 'EXPIRED'; until: string }
    | { state: 'QUERY'; reason: 'MISSED_TWICE' | 'REBOOK_EXPIRED'; canRaiseQuery: boolean; query: FollowUpQuery | null }
);

/** Staff view of one query (manager Queries page). */
export interface StaffFollowUpQuery extends FollowUpQuery {
    id: string;
    visit: { consultationId: string; startsAt: string };
    doctor: { id: string; name: string };
    patientName: string;
    booker: { name: string | null; mobile: string };
    followUps: { consultationId: string; status: ConsultationStatus; startsAt: string; doctorMissed: boolean }[];
}

/** The doctor's follow-up on a completed visit, and the next visit with them once it is booked. */
export interface BookingFollowUp {
    /** IST day, YYYY-MM-DD; null on old notes that only say "in N days". */
    on: string | null;
    days: number | null;
    note: string | null;
    booked: { consultationId: string; startsAt: string } | null;
}

/** "Let the doctor see my health record" on one booking. */
export interface RecordSharing {
    shared: boolean;
    sharedAt: string | null;
    /** The doctor's access ends then: 7 days after the visit. */
    until: string;
    /** It can be switched on now (the booking is live and the window has not passed). */
    canShare: boolean;
    /** When the doctor last opened the record, if ever. */
    lastViewedAt: string | null;
    version: string;
}

/** A file in the patient's medical records vault (Profile → Medical records). */
export interface PatientDocument {
    id: string;
    patientId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAt: string;
    /** Signed, expires within the hour. */
    url: string;
}

/** A file listed in the doctor's view of a shared record; opened one at a time (each open is logged). */
export interface SharedFile {
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAt: string;
}

export interface SharedPastConsultation {
    id: string;
    startsAt: string;
    type: ConsultationType;
    doctorName: string;
    specialty: string;
    note: Omit<ConsultNote, 'updatedAt'> | null;
    prescription: Prescription | null;
    attachments: SharedFile[];
}

/** Doctor → Patients: someone this doctor saw or is booked to see. */
export interface DoctorPatientSummary {
    id: string;
    name: string;
    age: number;
    gender: string;
    visits: number;
    lastVisitAt: string;
}

export interface DoctorPatientDetail {
    patient: { id: string; name: string; age: number; gender: string };
    /** This doctor's own visits only. */
    visits: {
        id: string; startsAt: string; endsAt: string; status: ConsultationStatus; type: ConsultationType;
        complaints: string | null; diagnosis: string | null; followUpDays: number | null;
        followUpOn?: string | null; followUpNote?: string | null;
        prescription: { id: string; version: number; issuedAt: string } | null;
    }[];
}

/** Super admin: the people on one account. */
export interface AdminAccountPerson {
    id: string; name: string; relation: string; age: number; gender: string; consultations: number; documents: number;
}

/** Super admin: one person's whole record (GET /admin/consult/patients/:id/record). Each view is audit-logged. */
export interface AdminPatientRecord {
    /** How many exist in all; the lists hold at most `listLimit`, newest first. */
    totals: { consultations: number; reports: number; consents: number; accessLog: number };
    listLimit: number;
    person: {
        id: string; name: string; relation: string; age: number; gender: string; dob: string | null; bloodGroup: string | null;
        allergies: string[]; allergiesConfirmedAt: string | null; chronicConditions: string[]; currentMedications: string[];
    };
    account: { id: string; name: string | null; mobile: string | null; status: string; deleted: boolean };
    consultations: {
        id: string; startsAt: string; status: ConsultationStatus; type: ConsultationType; feePaise: number; walletPaise: number; discountPaise: number;
        cancelReason: string | null; cancelledBy: string | null; endedAt: string | null; recordSharedAt: string | null; createdAt: string;
        promoCode: string | null;
        doctor: { id: string; displayName: string; specialty: { name: string } };
        note: Omit<ConsultNote, 'updatedAt'> | null;
        prescription: Prescription | null;
        voidedPrescriptions: { id: string; version: number; issuedAt: string; voidedAt: string; voidReason: string | null }[];
        attachments: SharedFile[];
        payments: { id: string; source: 'RAZORPAY' | 'WALLET'; amountPaise: number; status: string; razorpayPaymentId: string | null; capturedAt: string | null }[];
        refunds: { id: string; paymentId: string; reason: string; amountPaise: number; status: string; createdAt: string }[];
    }[];
    reports: { id: string; bookingId: string; label: string; isFullReport: boolean; fetchStatus: string; date: string }[];
    documents: SharedFile[];
    /** P8 vitals (older servers leave it out). */
    vitals?: RecordVitals;
    consents: { id: string; consultationId: string; granted: boolean; version: string; channel: string; userId: string | null; createdAt: string }[];
    accessLog: { id: string; at: string; action: string; targetId: string | null; consultationId: string; doctorName: string }[];
}

/** GET /doctor/me/consultations/:id/record */
export type SharedRecord =
    | {
        shared: true;
        until: string;
        reports: { id: string; label: string; isFullReport: boolean; date: string }[];
        consultations: SharedPastConsultation[];
        documents: SharedFile[];
        /** P8 vitals. null: the patient's consent predates vitals (v1 wording). Older servers leave it out. */
        vitals?: RecordVitals | null;
    }
    | { shared: false; reason: 'NOT_SHARED' | 'NOT_ACTIVE' | 'ENDED'; until: string };

export type SharedItemKind = 'documents' | 'attachments' | 'reports';
export type SharedItemLink =
    | { kind: 'report'; viewToken: string }
    | { kind: 'document' | 'attachment'; name: string; mimeType: string; url: string };

/** Self-serve reschedule: same doctor, until the cutoff before the start, a limited number of times. */
export interface SelfReschedule {
    allowed: boolean;
    /** Why not, in words for the patient; null when allowed. */
    reason: string | null;
    used: number;
    max: number;
    cutoffMinutes: number;
    /** How soon a new time may start, from the booking's rules (older servers leave it out). */
    minLeadMinutes?: number;
    /** Last moment a change is accepted. */
    deadline: string;
}

export type VerifyOutcome = 'confirmed' | 'reclaimed' | 'already' | 'refund_created' | 'flagged' | 'unknown_order';

export interface VerifyResponse {
    outcome: VerifyOutcome;
    status: ConsultationStatus;
}

export interface CancelPreview {
    percent: number;
    refundPaise: number;
    paidPaise: number;
    /** The parts of paidPaise / refundPaise that came from and go back to the DocNow wallet. */
    walletPaidPaise?: number;
    walletRefundPaise?: number;
    /** The cancellation policy saved with this booking (older servers leave it out). */
    policy?: { refundTiers: { minHoursBefore: number; percent: number }[]; doctorNoShowFullRefund: boolean };
    /** Set when the patient moved the booking: the tiers count to this earlier time. */
    refundBasisStartsAt?: string | null;
    /** Instant consult: a full refund on any cancel before the doctor joins. */
    instant?: boolean;
}

export interface CancelResult {
    status: ConsultationStatus;
    refundPaise: number;
    walletRefundPaise?: number;
    refundStatus: 'PENDING' | 'PROCESSED' | 'FAILED' | null;
}

export interface AvailabilityWindow {
    id?: string;
    /** 0 = Sunday, in Indian time. */
    dayOfWeek: number;
    startMinute: number;
    endMinute: number;
}

export interface DoctorProfileInput {
    displayName: string;
    specialtyId: string;
    qualification: string;
    registrationNumber: string;
    registrationCouncil: string;
    experienceYears: number;
    languages: string[];
    bio?: string;
    gender?: DoctorGender;
}

export type DoctorGender = 'Male' | 'Female' | 'Other';

export interface DoctorMe extends DoctorSummary {
    userId: string;
    registrationNumber: string;
    registrationCouncil: string;
    status: DoctorStatus;
    statusReason: string | null;
    specialtyId: string;
    availability: AvailabilityWindow[];
    /** Recent changes sent for approval, newest first. Only GET /doctor/me sends it. */
    changeRequests?: DoctorChangeRequest[];
}

export type DoctorChangeKind = 'AVAILABILITY' | 'PROFILE';
export type DoctorChangeStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export interface HoursChange {
    windows: AvailabilityWindow[];
    slotMinutes: number;
}
export interface ProfileChange {
    bio?: string | null;
    languages?: string[];
    experienceYears?: number;
}

/** A doctor's new hours or profile text waiting for (or decided by) a super admin. */
export interface DoctorChangeRequest {
    id: string;
    kind: DoctorChangeKind;
    /** WITHDRAWN only in the doctor's own list: a change they took back. */
    status: DoctorChangeStatus | 'WITHDRAWN';
    payload: HoursChange | ProfileChange;
    /** The live values when the doctor sent it. */
    previous: HoursChange | ProfileChange;
    reviewReason: string | null;
    createdAt: string;
    reviewedAt: string | null;
}

export interface AdminDoctorChange extends DoctorChangeRequest {
    doctorId: string;
    doctor: { id: string; displayName: string; photoUrl: string | null; status: DoctorStatus; specialty: { name: string } | null };
    /** The doctor's values now, to compare with the request. */
    live: HoursChange | ProfileChange;
    /** Pending hours only: booked appointments outside the new hours (they stay booked). */
    bookedOutsideNewHours: number | null;
}

export interface RecentLeave {
    id: string;
    doctorId: string;
    startsAt: string;
    endsAt: string;
    reason: string | null;
    createdAt: string;
    doctor: { id: string; displayName: string };
    bookedInside: number;
}

export interface DoctorChangeQueue {
    requests: AdminDoctorChange[];
    recentLeave: RecentLeave[];
}

export interface LeaveEntry {
    id: string;
    startsAt: string;
    endsAt: string;
    reason: string | null;
}

export interface AdminDoctor extends Omit<DoctorMe, 'changeRequests'> {
    user?: { mobile: string; email?: string | null };
    /** Changes waiting for approval. Only the detail route sends it. */
    pendingChanges?: { id: string; kind: DoctorChangeKind; createdAt: string }[];
    /** Doctor no-shows in the last 30 days. Only the list route sends it. */
    noShows30d?: number;
}

export interface RefundTier {
    minHoursBefore: number;
    percent: number;
}

export interface ConsultRules {
    refundTiers: RefundTier[];
    doctorNoShowWaitMinutes: number;
    patientNoShowWaitMinutes: number;
    doctorNoShowOutcome: 'FULL_REFUND';
    platformFeeBps: number;
    holdMinutes: number;
    minLeadMinutes: number;
    uploadLimitMb: number;
    /** A patient can change the time until this long before the start. */
    rescheduleCutoffMinutes: number;
    /** Changes allowed per booking; 0 turns self-serve reschedule off. */
    maxReschedules: number;
}

export interface PolicyVersion {
    id: string;
    version: number;
    isActive: boolean;
    rules: ConsultRules;
    reason: string | null;
    createdAt: string;
}

export interface PolicyResponse {
    active: { id: string; version: number; rules: ConsultRules; reason: string | null; createdAt: string };
    versions: PolicyVersion[];
}

export interface FlaggedPayment {
    id: string;
    status: ConsultationStatus;
    reviewReason: string | null;
    feePaise: number;
    /** Paid from the wallet / taken off by a promo; Razorpay was due feePaise minus both (older servers leave them out). */
    walletPaise?: number;
    discountPaise?: number;
    updatedAt: string;
}

export interface RefundNeedingStaff {
    id: string;
    consultationId: string;
    reason: string;
    amountPaise: number;
    status: string;
    attempts: number;
    lastError: string | null;
    failureConfirmed: boolean;
}

export interface ReviewQueue {
    flaggedPayments: FlaggedPayment[];
    refundsNeedingStaff: RefundNeedingStaff[];
}

// ── Video room and prescriptions ────────────────────────

export interface JoinResponse {
    /** LiveKit server URL (wss). */
    url: string;
    roomId: string;
    /** `doctor`, `patient`, or an `-audio` variant that may only publish the microphone. */
    role: string;
    /** LiveKit access token for this person and room; it carries their display name. */
    token: string;
}

export type DoseTime = 'MORNING' | 'AFTERNOON' | 'NIGHT';
export type FoodTiming = 'BEFORE_FOOD' | 'AFTER_FOOD' | 'WITH_FOOD' | 'EMPTY_STOMACH';

/**
 * One prescribed medicine. Prescriptions issued before the structured fields (strength, doseTimes,
 * foodTiming, durationDays) have only the free-text ones, so those are optional when reading.
 */
export interface Medicine {
    name: string;
    strength?: string;
    /** How much each time, e.g. "1 tablet". */
    dose: string;
    /** Free text for what the times can't say: "Only when needed". */
    frequency: string;
    doseTimes?: DoseTime[];
    foodTiming?: FoodTiming | null;
    durationDays?: number | null;
    /** Old free-text duration. */
    duration: string;
    instructions: string;
    /** An either/or salt: take this OR the medicine above, never both. Shares its dose, times and days. */
    alternative?: { name: string; strength?: string } | null;
}

export interface RecommendedTest {
    code: string;
    name: string;
}

export interface Prescription {
    id: string;
    consultationId: string;
    /** Starts at 1; a correction voids the current version and issues the next. */
    version: number;
    medicines: Medicine[];
    recommendedTests: RecommendedTest[];
    advice: string | null;
    doctorSnapshot: { displayName: string; qualification: string; registrationNumber: string; registrationCouncil: string; specialty: string };
    patientSnapshot: { name: string; age: number; gender: string };
    issuedAt: string;
}

export interface PrescriptionInput {
    medicines: Medicine[];
    testCodes: string[];
    advice?: string;
}

export interface ConsultNote {
    complaints: string | null;
    findings: string | null;
    diagnosis: string | null;
    advice: string | null;
    /** Old notes only ("in N days"); new notes set followUpOn instead. */
    followUpDays: number | null;
    /** P12: the follow-up day (IST, YYYY-MM-DD) and what it is for. */
    followUpOn?: string | null;
    followUpNote?: string | null;
    updatedAt: string;
}

export interface NoteInput {
    complaints?: string;
    findings?: string;
    diagnosis?: string;
    advice?: string;
    followUpDays?: number | null;
    followUpOn?: string | null;
    followUpNote?: string | null;
}

export interface CartAddResult {
    added: string[];
    skipped: { code: string; reason: string }[];
}

export interface DoctorConsultationItem {
    id: string;
    startsAt: string;
    endsAt: string;
    status: ConsultationStatus;
    type: ConsultationType;
    isInstant?: boolean;
    /** A free follow-up of an earlier visit with this doctor. */
    isFollowUp?: boolean;
    patientName: string;
}

export interface DoctorConsultationPage {
    items: DoctorConsultationItem[];
    nextCursor: string | null;
}

export interface DoctorConsultationRecord {
    id: string;
    status: ConsultationStatus;
    type: ConsultationType;
    /** Instant consults: what the patient typed when asking for a doctor now. */
    isInstant?: boolean;
    instantReason?: string | null;
    /** A free follow-up: the earlier visit with this doctor it follows up. */
    isFollowUp?: boolean;
    followUpOf?: { consultationId: string; startsAt: string } | null;
    startsAt: string;
    slot: { endsAt: string };
    patient: {
        name: string;
        age: number;
        gender: string;
        // Clinical snapshot from the family intake (older servers leave these out).
        relation?: string;
        preferredLanguage?: string;
        bloodGroup?: string | null;
        allergies?: string[];
        /** With an empty list: set means "no known allergies", null means nobody asked. */
        allergiesConfirmedAt?: string | null;
        chronicConditions?: string[];
        currentMedications?: string[];
    };
    patientJoinedAt: string | null;
    doctorJoinedAt: string | null;
    /** Family bookings: who booked and whether they co-join to assist. */
    caregiver?: { name: string; relation: string; coJoining: boolean; joinedAt: string | null } | null;
    /** DocNow lab reports shared for this consultation; `viewToken` opens /api/reports/public/:token. */
    attachedReports?: { id: string; label: string; isFullReport: boolean; date: string; viewToken: string }[];
    /** Photos / PDFs of outside records the booker uploaded; `url` is signed and expires within the hour. */
    attachments?: ConsultAttachment[];
    note: ConsultNote | null;
    /** The days the follow-up date picker allows (IST, YYYY-MM-DD). */
    followUpRange?: { min: string; max: string };
    /** The current version only; voided ones are in previousVersions. */
    prescription: Prescription | null;
    previousVersions: PrescriptionVersion[];
}

export interface ConsultAttachment {
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    uploadedAt: string;
    url: string;
}

export interface PrescriptionVersion {
    id: string;
    version: number;
    issuedAt: string;
    voidedAt: string;
    voidReason: string | null;
}

// ── Admin appointments ──────────────────────────────────

export interface AdminAppointment {
    id: string;
    status: ConsultationStatus;
    type: ConsultationType;
    startsAt: string;
    endsAt: string;
    feePaise: number;
    platformFeePaise: number;
    /** Older servers leave these out. */
    walletPaise?: number;
    discountPaise?: number;
    promoCode?: { code: string } | null;
    patientJoinedAt: string | null;
    doctorJoinedAt: string | null;
    startedAt: string | null;
    endedAt: string | null;
    reviewReason: string | null;
    doctor: { id: string; displayName: string; specialty: { name: string } };
    patient: { name: string };
    user: { mobile: string };
    prescriptionIssuedAt: string | null;
    prescriptionVersion: number | null;
}

export interface AdminAppointmentDetail extends AdminAppointment {
    payments: { id: string; source?: 'RAZORPAY' | 'WALLET'; status: 'CREATED' | 'CAPTURED' | 'FAILED' | 'RELEASED'; amountPaise: number; razorpayPaymentId: string | null; createdAt: string }[];
    refunds: { id: string; status: 'PENDING' | 'PROCESSED' | 'FAILED'; amountPaise: number; createdAt: string }[];
    cancelledBy: string | null;
    cancelReason: string | null;
    cancelledAt: string | null;
    createdAt: string;
}

// ── Manager: no-shows and late joins ───────────────────

export type AttendanceOutcome = 'ON_TIME' | 'LATE' | 'NO_SHOW' | 'NOT_JOINED';

export interface AttendanceSide {
    outcome: AttendanceOutcome;
    joinedAt: string | null;
    minutesLate: number | null;
}

export interface AttendanceCounts {
    consultations: number;
    noShows: number;
    late: number;
    avgMinutesLate: number | null;
}

export interface AttendanceReport {
    from: string;
    to: string;
    lateAfterMinutes: number;
    /** More consultations than one report loads: counts are partial, pick a shorter range. */
    truncated: boolean;
    totals: { consultations: number; doctor: AttendanceCounts; patient: AttendanceCounts };
    doctors: (AttendanceCounts & { doctorId: string; name: string })[];
    patients: (AttendanceCounts & { patientId: string; name: string; mobile: string | null })[];
    /** All problem consultations in the range; `issues` holds only the newest ones (the CSV has all). */
    issuesTotal: number;
    issues: {
        consultationId: string;
        startsAt: string;
        /** MOVED: the appointment a late doctor lost (see `moved`). */
        status: ConsultationStatus | 'MOVED';
        doctorId: string;
        doctorName: string;
        patientId: string;
        patientName: string;
        mobile: string | null;
        doctor: AttendanceSide;
        patient: AttendanceSide;
        /** The patient moved away because this doctor was late; startsAt is the original time. */
        moved?: { moveId: string; kind: 'DOCTOR_LATE_RESCHEDULE' | 'DOCTOR_LATE_REASSIGN'; toDoctorName: string; toStartsAt: string } | null;
    }[];
}

/** A promo code's effect on one doctor's fee (POST /consult/promos/check, GET /consult/promos). */
export interface ConsultPromoQuote {
    code: string;
    description: string | null;
    discountPaise: number;
}

// ── Consult a Doc now (P10) ──

/** The patient's instant request. A ring in progress shows as SEARCHING: who is asked is never shown. */
export type InstantStatus = 'SEARCHING' | 'ACCEPTED' | 'BOOKED' | 'CANCELLED' | 'NO_MATCH' | 'UNPAID';

export interface InstantDoctor {
    id: string;
    displayName: string;
    photoUrl: string | null;
    qualification: string;
    experienceYears: number;
    languages: string[];
    specialty: string;
    feePaise: number;
}

export interface InstantView {
    id: string;
    status: InstantStatus;
    reason: string;
    shareRecord: boolean;
    patient: { id: string; name: string; relation: string | null };
    createdAt: string;
    searchEndsAt: string;
    serverTime: string;
    /** 1 = next in line. Only while searching. */
    position: number | null;
    /** A Doc is being asked right now (which one is never shown). */
    asking?: boolean;
    doctorsOnline: number | null;
    doctorsFree: number | null;
    /** Only once a doctor accepted. */
    doctor: InstantDoctor | null;
    payBy: string | null;
    slotId: string | null;
    consultationId: string | null;
    consultationStatus: ConsultationStatus | null;
}

export interface InstantAvailability {
    specialty: { id: string; name: string; slug: string } | null;
    online: number;
    free: number;
    feeMinPaise: number | null;
    feeMaxPaise: number | null;
    /** Only when nobody is online: the earliest bookable GP time. */
    nextSlot: { slotId: string; startsAt: string; doctorId: string; doctorName: string; feePaise: number } | null;
}

export interface DoctorInstantState {
    /** An approved General Physician: the only doctors who take instant consults. */
    eligible: boolean;
    online: boolean;
    onlineSince: string | null;
    /** Why the doctor went offline when they did not switch off themselves. */
    offlineReason: 'TIMEOUT' | 'MISSED_RINGS' | string | null;
    inConsult: boolean;
    /** Not in a call, but a booked patient is due soon, so no rings come. */
    bookedSoon?: boolean;
    ring: {
        id: string;
        ringExpiresAt: string;
        reason: string;
        patientAge: number;
        patientGender: string;
        allergies: string[];
        allergiesConfirmed: boolean;
        feePaise: number | null;
    } | null;
    accepted: {
        id: string;
        reason: string;
        patientName: string;
        patientAge: number;
        patientGender: string;
        payBy: string | null;
        consultationId: string | null;
        paid: boolean;
    } | null;
    toJoin: { consultationId: string; patientName: string; reason: string } | null;
    serverTime: string;
}

// ── Super admin "Online now" (P10c) ──

export type InstantOnlineState = 'FREE' | 'RINGING' | 'WAITING_PAYMENT' | 'IN_CALL' | 'SCHEDULED_SOON';

export interface AdminInstantLive {
    now: string;
    online: number;
    free: number;
    /** Every live request; `requests` lists at most the 100 oldest. */
    waitingTotal: number;
    doctors: { doctorId: string; doctorName: string; state: InstantOnlineState; onlineSince: string; onlineSeconds: number; missedRings: number }[];
    /** No patient name or reason here: open one request to see them (logged). */
    requests: {
        id: string;
        status: 'SEARCHING' | 'RINGING' | 'ACCEPTED';
        createdAt: string;
        waitingSeconds: number;
        searchEndsAt: string;
        ringExpiresAt: string | null;
        payBy: string | null;
        doctorsTried: number;
        doctor: { id: string; name: string } | null;
    }[];
}

export interface AdminInstantRequestDetail {
    id: string;
    status: 'SEARCHING' | 'RINGING' | 'ACCEPTED' | 'BOOKED' | 'CANCELLED' | 'NO_MATCH' | 'UNPAID';
    reason: string;
    shareRecord: boolean;
    createdAt: string;
    searchEndsAt: string;
    endedAt: string | null;
    acceptedAt: string | null;
    payBy: string | null;
    doctorsTried: number;
    patient: { name: string; gender: string; age: number | null };
    doctor: { id: string; name: string } | null;
    passedBy: { id: string; name: string }[];
    consultationId: string | null;
}

export type InstantOutcomeWindow = '24h' | '7d';

export interface AdminInstantOutcomes {
    window: InstantOutcomeWindow;
    since: string;
    counts: { booked: number; noDoctorFound: number; unpaid: number; cancelled: number; latePaymentsRefunded: number; switchedOfflineMissedRings: number };
    lateRefunds: { id: string; consultationId: string; amountPaise: number; status: string; createdAt: string }[];
    switchedOffline: { id: string; at: string; doctorId: string; doctorName: string }[];
    rules: { missedRingsLimit: number; searchMinutes: number };
}

export interface AdminPresenceHours {
    from: string;
    to: string;
    doctors: {
        doctorId: string;
        doctorName: string;
        totalSeconds: number;
        days: { day: string; seconds: number; sessions: number }[];
    }[];
}

/** A doctor's saved group of medicines ("BP"), added to a prescription in one tap. */
export interface MedicineSet {
    id: string;
    name: string;
    medicines: Medicine[];
    updatedAt: string;
}
