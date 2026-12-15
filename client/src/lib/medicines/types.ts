/** Medicines, first step: the shapes /api/medicines and /api/admin/medicines return (server/src/modules/medicines). */
export type MedicineRequestKind = 'PRESCRIPTION' | 'CALLBACK';
export type MedicineRequestStatus = 'NEW' | 'CONTACTED' | 'ORDERED' | 'CLOSED';

export interface MedicineFile {
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    /** Signed, short-lived. */
    url: string;
}

export interface OwnMedicineRequest {
    id: string;
    kind: MedicineRequestKind;
    status: MedicineRequestStatus;
    note: string | null;
    createdAt: string;
    updatedAt: string;
    patient: { id: string; name: string; relation: string } | null;
    files: MedicineFile[];
}

export interface AdminMedicineRequest {
    id: string;
    kind: MedicineRequestKind;
    status: MedicineRequestStatus;
    note: string | null;
    adminNote: string | null;
    mobile: string;
    createdAt: string;
    handledAt: string | null;
    handledBy: { id: string; name: string | null } | null;
    user: { id: string; name: string | null; mobile: string };
    patient: { id: string; name: string; relation: string; age: number; gender: string } | null;
    files: MedicineFile[];
}

export interface MedicineSummary {
    new: number;
    prescriptions: number;
    callbacks: number;
}

/** What the patient sees for each status. */
export const PATIENT_STATUS: Record<MedicineRequestStatus, { label: string; tone: 'amber' | 'blue' | 'green' | 'gray' }> = {
    NEW: { label: 'Received', tone: 'amber' },
    CONTACTED: { label: 'We called you', tone: 'blue' },
    ORDERED: { label: 'Order placed', tone: 'green' },
    CLOSED: { label: 'Closed', tone: 'gray' },
};

/** What the team sees for each status. */
export const ADMIN_STATUS: Record<MedicineRequestStatus, string> = {
    NEW: 'New',
    CONTACTED: 'Contacted',
    ORDERED: 'Ordered',
    CLOSED: 'Closed',
};
