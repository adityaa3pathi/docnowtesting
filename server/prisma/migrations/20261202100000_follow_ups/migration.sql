-- P12: a follow-up date and note on the doctor's notes (replaces the "in N days" number for new notes).
ALTER TABLE "ConsultationNote" ADD COLUMN "followUpOn" DATE;
ALTER TABLE "ConsultationNote" ADD COLUMN "followUpNote" TEXT;

-- CreateIndex
CREATE INDEX "ConsultationNote_followUpOn_idx" ON "ConsultationNote"("followUpOn");
