-- A doctor's saved medicine sets (e.g. "BP"), added to a prescription in one tap.
CREATE TABLE "DoctorMedicineSet" (
    "id" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "medicines" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DoctorMedicineSet_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DoctorMedicineSet_doctorId_name_key" ON "DoctorMedicineSet"("doctorId", "name");
CREATE INDEX "DoctorMedicineSet_doctorId_idx" ON "DoctorMedicineSet"("doctorId");
ALTER TABLE "DoctorMedicineSet" ADD CONSTRAINT "DoctorMedicineSet_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "DoctorProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
