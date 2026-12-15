/**
 * Saved medicine sets (client, 2026-12-15: "BP ki multiple medicines ko combine karke likh sake").
 * A doctor saves a group once, e.g. "BP" = Telmisartan 40 + Amlodipine 5 + Ecosprin 75 with their
 * doses, and adds the whole group to a prescription in one tap. The pad copies the medicines in, so
 * the doctor can still change them for this patient; the set itself is not touched.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../db';
import { DoctorError } from './doctors.status';
import { medicineSchema } from './consultations.medicine';

export const MAX_SETS_PER_DOCTOR = 50;
export const MAX_MEDICINES_PER_SET = 20;

export const medicineSetSchema = z.object({
    name: z.string().trim().min(1, 'Name the set, e.g. BP').max(60, 'Keep the name under 60 characters'),
    medicines: z.array(medicineSchema).min(1, 'Add at least one medicine to the set').max(MAX_MEDICINES_PER_SET, `A set can hold up to ${MAX_MEDICINES_PER_SET} medicines`),
});
export type MedicineSetInput = z.infer<typeof medicineSetSchema>;

type Db = Pick<PrismaClient, 'doctorMedicineSet'>;
const view = (s: { id: string; name: string; medicines: Prisma.JsonValue; updatedAt: Date }) => ({ id: s.id, name: s.name, medicines: s.medicines, updatedAt: s.updatedAt });
const duplicate = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const sameName = (name: string) => new DoctorError(409, `You already have a set called "${name}". Pick another name or update that one.`);

/** The doctor's sets, A to Z. */
export async function listMedicineSets(doctorId: string, db: Db = prisma) {
    const rows = await db.doctorMedicineSet.findMany({ where: { doctorId }, orderBy: { name: 'asc' } });
    return { sets: rows.map(view), max: MAX_SETS_PER_DOCTOR };
}

export async function createMedicineSet(doctorId: string, input: MedicineSetInput, db: Db = prisma) {
    if ((await db.doctorMedicineSet.count({ where: { doctorId } })) >= MAX_SETS_PER_DOCTOR) {
        throw new DoctorError(409, `You can keep up to ${MAX_SETS_PER_DOCTOR} sets. Delete one to add another.`);
    }
    try {
        return view(await db.doctorMedicineSet.create({ data: { doctorId, name: input.name, medicines: input.medicines } }));
    } catch (e) {
        if (duplicate(e)) throw sameName(input.name);
        throw e;
    }
}

/** Rename it or change its medicines. Another doctor's set reads as missing. */
export async function updateMedicineSet(doctorId: string, id: string, input: MedicineSetInput, db: Db = prisma) {
    try {
        const res = await db.doctorMedicineSet.updateMany({ where: { id, doctorId }, data: { name: input.name, medicines: input.medicines } });
        if (res.count === 0) throw new DoctorError(404, 'Not found');
    } catch (e) {
        if (duplicate(e)) throw sameName(input.name);
        throw e;
    }
    return view(await db.doctorMedicineSet.findUniqueOrThrow({ where: { id } }));
}

export async function deleteMedicineSet(doctorId: string, id: string, db: Db = prisma) {
    const res = await db.doctorMedicineSet.deleteMany({ where: { id, doctorId } });
    if (res.count === 0) throw new DoctorError(404, 'Not found');
    return { id, removed: true };
}
