-- Feature flags for the consult dark launch. Additive only: three new tables and two seed rows.
-- Both flags start OFF, so deploying this changes nothing for anyone but super admins.

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "FeatureFlagTester" (
    "flagKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureFlagTester_pkey" PRIMARY KEY ("flagKey","userId")
);

-- CreateTable
CREATE TABLE "FeatureFlagAudit" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "oldValue" JSONB,
    "newValue" JSONB,
    "targetUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureFlagAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FeatureFlagTester_userId_idx" ON "FeatureFlagTester"("userId");

-- CreateIndex
CREATE INDEX "FeatureFlagAudit_flagKey_createdAt_idx" ON "FeatureFlagAudit"("flagKey", "createdAt");

-- AddForeignKey
ALTER TABLE "FeatureFlagTester" ADD CONSTRAINT "FeatureFlagTester_flagKey_fkey" FOREIGN KEY ("flagKey") REFERENCES "FeatureFlag"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeatureFlagTester" ADD CONSTRAINT "FeatureFlagTester_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed: both flags OFF.
INSERT INTO "FeatureFlag" ("key", "enabled", "description", "updatedAt") VALUES
    ('consult', false, 'Doctor consultations: booking, doctor portal, records, vitals, medicine reminders, reviews, earnings', CURRENT_TIMESTAMP),
    ('push_campaigns', false, 'Super-admin push campaigns (offers and updates)', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
