-- CreateEnum
CREATE TYPE "DoctorPayModel" AS ENUM ('COMMISSION', 'PAYROLL', 'SUBSCRIPTION');

-- CreateEnum
CREATE TYPE "PayrollBasis" AS ENUM ('MONTHLY', 'HOURLY');

-- CreateEnum
CREATE TYPE "DoctorLedgerKind" AS ENUM ('CONSULT_EARNING', 'NO_SHOW_PENALTY', 'PAYROLL', 'SUBSCRIPTION_FEE', 'SUBSCRIPTION_EXTRA', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('CLOSED', 'PAID');

-- CreateTable
CREATE TABLE "DoctorContract" (
    "id" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "model" "DoctorPayModel" NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "commissionBps" INTEGER,
    "payrollBasis" "PayrollBasis",
    "monthlySalaryPaise" INTEGER,
    "hourlyRatePaise" INTEGER,
    "subscriptionFeePaise" INTEGER,
    "includedConsults" INTEGER,
    "extraConsultPaise" INTEGER,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DoctorContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorLedgerEntry" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "kind" "DoctorLedgerKind" NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "consultationId" TEXT,
    "contractId" TEXT,
    "feePaise" INTEGER,
    "discountPaise" INTEGER,
    "cardPaise" INTEGER,
    "gatewayPaise" INTEGER,
    "docnowPaise" INTEGER,
    "penaltyNumber" INTEGER,
    "removalFlag" BOOLEAN NOT NULL DEFAULT false,
    "quantity" INTEGER,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DoctorLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorSettlement" (
    "id" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'CLOSED',
    "contractSnapshot" JSONB NOT NULL,
    "consultCount" INTEGER NOT NULL,
    "earningsPaise" INTEGER NOT NULL,
    "penaltiesPaise" INTEGER NOT NULL,
    "payrollPaise" INTEGER NOT NULL,
    "subscriptionPaise" INTEGER NOT NULL,
    "adjustmentsPaise" INTEGER NOT NULL,
    "carryInPaise" INTEGER NOT NULL,
    "totalPaise" INTEGER NOT NULL,
    "payablePaise" INTEGER NOT NULL,
    "carryOutPaise" INTEGER NOT NULL,
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "paidReference" TEXT,
    "paidById" TEXT,
    "paidMarkedAt" TIMESTAMP(3),

    CONSTRAINT "DoctorSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DoctorContract_doctorId_effectiveFrom_key" ON "DoctorContract"("doctorId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorLedgerEntry_key_key" ON "DoctorLedgerEntry"("key");

-- CreateIndex
CREATE INDEX "DoctorLedgerEntry_doctorId_periodStart_idx" ON "DoctorLedgerEntry"("doctorId", "periodStart");

-- CreateIndex
CREATE INDEX "DoctorLedgerEntry_kind_removalFlag_idx" ON "DoctorLedgerEntry"("kind", "removalFlag");

-- CreateIndex
CREATE INDEX "DoctorLedgerEntry_consultationId_idx" ON "DoctorLedgerEntry"("consultationId");

-- CreateIndex
CREATE INDEX "DoctorSettlement_periodStart_status_idx" ON "DoctorSettlement"("periodStart", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorSettlement_doctorId_periodStart_key" ON "DoctorSettlement"("doctorId", "periodStart");

-- AddForeignKey
ALTER TABLE "DoctorContract" ADD CONSTRAINT "DoctorContract_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "DoctorProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorLedgerEntry" ADD CONSTRAINT "DoctorLedgerEntry_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "DoctorProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorSettlement" ADD CONSTRAINT "DoctorSettlement_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "DoctorProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Raw SQL below: Prisma cannot express these. Keep them in any later generated migration.

-- Each contract carries exactly the numbers its model needs.
ALTER TABLE "DoctorContract" ADD CONSTRAINT "DoctorContract_model_fields" CHECK (
    ("model" = 'COMMISSION' AND "commissionBps" BETWEEN 0 AND 10000
        AND "payrollBasis" IS NULL AND "monthlySalaryPaise" IS NULL AND "hourlyRatePaise" IS NULL
        AND "subscriptionFeePaise" IS NULL AND "includedConsults" IS NULL AND "extraConsultPaise" IS NULL)
 OR ("model" = 'PAYROLL' AND "commissionBps" IS NULL
        AND (("payrollBasis" = 'MONTHLY' AND "monthlySalaryPaise" >= 0 AND "hourlyRatePaise" IS NULL)
          OR ("payrollBasis" = 'HOURLY' AND "hourlyRatePaise" >= 0 AND "monthlySalaryPaise" IS NULL))
        AND "subscriptionFeePaise" IS NULL AND "includedConsults" IS NULL AND "extraConsultPaise" IS NULL)
 OR ("model" = 'SUBSCRIPTION' AND "commissionBps" IS NULL
        AND "payrollBasis" IS NULL AND "monthlySalaryPaise" IS NULL AND "hourlyRatePaise" IS NULL
        AND "subscriptionFeePaise" >= 0 AND "includedConsults" >= 0 AND "extraConsultPaise" >= 0)
);

-- The ledger is append-only: a correction is a new ADJUSTMENT row, never an edit.
CREATE FUNCTION doctor_ledger_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'DoctorLedgerEntry is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "DoctorLedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "DoctorLedgerEntry"
    FOR EACH ROW EXECUTE FUNCTION doctor_ledger_append_only();

-- A closed month's totals never change; only CLOSED -> PAID with the transfer details.
CREATE FUNCTION doctor_settlement_locked() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'DoctorSettlement rows cannot be deleted';
    END IF;
    IF OLD.status = 'PAID'
       OR NEW.status <> 'PAID'
       OR (NEW."doctorId", NEW."periodStart", NEW."periodEnd", NEW."contractSnapshot", NEW."consultCount", NEW."earningsPaise",
           NEW."penaltiesPaise", NEW."payrollPaise", NEW."subscriptionPaise", NEW."adjustmentsPaise", NEW."carryInPaise",
           NEW."totalPaise", NEW."payablePaise", NEW."carryOutPaise", NEW."closedById", NEW."closedAt")
          IS DISTINCT FROM
          (OLD."doctorId", OLD."periodStart", OLD."periodEnd", OLD."contractSnapshot", OLD."consultCount", OLD."earningsPaise",
           OLD."penaltiesPaise", OLD."payrollPaise", OLD."subscriptionPaise", OLD."adjustmentsPaise", OLD."carryInPaise",
           OLD."totalPaise", OLD."payablePaise", OLD."carryOutPaise", OLD."closedById", OLD."closedAt") THEN
        RAISE EXCEPTION 'A closed DoctorSettlement can only be marked paid';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "DoctorSettlement_locked" BEFORE UPDATE OR DELETE ON "DoctorSettlement"
    FOR EACH ROW EXECUTE FUNCTION doctor_settlement_locked();
