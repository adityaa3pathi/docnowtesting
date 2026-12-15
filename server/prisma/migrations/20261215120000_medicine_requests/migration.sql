-- Medicines, first step: prescription uploads and call-back requests, worked from the admin Medicines page.
CREATE TYPE "MedicineRequestKind" AS ENUM ('PRESCRIPTION', 'CALLBACK');
CREATE TYPE "MedicineRequestStatus" AS ENUM ('NEW', 'CONTACTED', 'ORDERED', 'CLOSED');

CREATE TABLE "MedicineRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "patientId" TEXT,
    "kind" "MedicineRequestKind" NOT NULL,
    "status" "MedicineRequestStatus" NOT NULL DEFAULT 'NEW',
    "note" TEXT,
    "mobile" TEXT NOT NULL,
    "adminNote" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MedicineRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MedicineRequest_userId_createdAt_idx" ON "MedicineRequest"("userId", "createdAt");
CREATE INDEX "MedicineRequest_status_createdAt_idx" ON "MedicineRequest"("status", "createdAt");
ALTER TABLE "MedicineRequest" ADD CONSTRAINT "MedicineRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MedicineRequest" ADD CONSTRAINT "MedicineRequest_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "MedicineRequest" ADD CONSTRAINT "MedicineRequest_handledById_fkey" FOREIGN KEY ("handledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "MedicineRequestFile" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MedicineRequestFile_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MedicineRequestFile_storageKey_key" ON "MedicineRequestFile"("storageKey");
CREATE INDEX "MedicineRequestFile_requestId_idx" ON "MedicineRequestFile"("requestId");
ALTER TABLE "MedicineRequestFile" ADD CONSTRAINT "MedicineRequestFile_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "MedicineRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
