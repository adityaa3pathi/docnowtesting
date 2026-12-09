-- Free follow-up (7 days after a completed visit; one free rebook within 30 days after a doctor
-- miss) and the customer's query when the doctor keeps missing it.
CREATE TYPE "ConsultQueryStatus" AS ENUM ('OPEN', 'RESOLVED');

ALTER TABLE "Consultation" ADD COLUMN "followUpOfId" TEXT;
ALTER TABLE "Consultation" ADD COLUMN "followUpUntil" TIMESTAMP(3);
CREATE INDEX "Consultation_followUpOfId_idx" ON "Consultation"("followUpOfId");
ALTER TABLE "Consultation" ADD CONSTRAINT "Consultation_followUpOfId_fkey" FOREIGN KEY ("followUpOfId") REFERENCES "Consultation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ConsultQuery" (
    "id" TEXT NOT NULL,
    "consultationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" "ConsultQueryStatus" NOT NULL DEFAULT 'OPEN',
    "reply" TEXT,
    "repliedById" TEXT,
    "repliedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ConsultQuery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ConsultQuery_consultationId_key" ON "ConsultQuery"("consultationId");
CREATE INDEX "ConsultQuery_status_createdAt_idx" ON "ConsultQuery"("status", "createdAt");
ALTER TABLE "ConsultQuery" ADD CONSTRAINT "ConsultQuery_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ConsultQuery" ADD CONSTRAINT "ConsultQuery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
