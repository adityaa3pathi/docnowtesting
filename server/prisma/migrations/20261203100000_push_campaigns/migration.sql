-- P14 S1: push campaigns. Offer/update consent on NotificationPreference (+ append-only history),
-- app version and last-seen on PushToken, the marketing facts table campaign audiences read,
-- pincode cities, saved audiences, campaigns with their per-recipient outbox, and Expo tickets for receipts.

-- CreateEnum
CREATE TYPE "PushCampaignKind" AS ENUM ('PROMOTIONAL', 'SERVICE');

-- CreateEnum
CREATE TYPE "PushCampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "PushDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'SKIPPED', 'FAILED');

-- AlterTable
ALTER TABLE "NotificationPreference" ADD COLUMN     "optInAt" TIMESTAMP(3),
ADD COLUMN     "optInSource" TEXT,
ADD COLUMN     "promotionalOptIn" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "updatesOn" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "PushToken" ADD COLUMN     "appVersion" TEXT,
ADD COLUMN     "appVersionCode" INTEGER,
ADD COLUMN     "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "NotificationConsentEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "value" BOOLEAN NOT NULL,
    "source" TEXT NOT NULL,
    "appVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationConsentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserMarketingFacts" (
    "userId" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "active" BOOLEAN NOT NULL,
    "signedUpAt" TIMESTAMP(3) NOT NULL,
    "paidLabOrders" INTEGER NOT NULL DEFAULT 0,
    "paidConsults" INTEGER NOT NULL DEFAULT 0,
    "lastPaidAt" TIMESTAMP(3),
    "lastPackageAt" TIMESTAMP(3),
    "cartItems" INTEGER NOT NULL DEFAULT 0,
    "cartActiveAt" TIMESTAMP(3),
    "walletPaise" INTEGER NOT NULL DEFAULT 0,
    "promoCodeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hasReferred" BOOLEAN NOT NULL DEFAULT false,
    "familyCount" INTEGER NOT NULL DEFAULT 0,
    "hasFamily60" BOOLEAN NOT NULL DEFAULT false,
    "ageBand" TEXT,
    "gender" TEXT,
    "pincode" TEXT,
    "city" TEXT,
    "campIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fromManager" BOOLEAN NOT NULL DEFAULT false,
    "referredSignup" BOOLEAN NOT NULL DEFAULT false,
    "refreshedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserMarketingFacts_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "PincodeCity" (
    "pincode" TEXT NOT NULL,
    "city" TEXT,
    "district" TEXT,
    "state" TEXT,
    "found" BOOLEAN NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PincodeCity_pkey" PRIMARY KEY ("pincode")
);

-- CreateTable
CREATE TABLE "SavedAudience" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedAudience_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "PushCampaignKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "audience" JSONB NOT NULL,
    "textVersion" INTEGER NOT NULL DEFAULT 1,
    "testedVersion" INTEGER NOT NULL DEFAULT 0,
    "scheduledFor" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" "PushCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "sentById" TEXT,
    "cancelledById" TEXT,
    "copiedFromId" TEXT,
    "recipientCount" INTEGER,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "failure" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushCampaignDelivery" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "PushDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "skipReason" TEXT,
    "claimedAt" TIMESTAMP(3),
    "ticketIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sentAt" TIMESTAMP(3),
    "receiptStatus" TEXT,
    "openedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushCampaignDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushTicket" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "deliveryId" TEXT,
    "status" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedAt" TIMESTAMP(3),

    CONSTRAINT "PushTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NotificationConsentEvent_userId_createdAt_idx" ON "NotificationConsentEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "UserMarketingFacts_city_idx" ON "UserMarketingFacts"("city");

-- CreateIndex
CREATE INDEX "UserMarketingFacts_pincode_idx" ON "UserMarketingFacts"("pincode");

-- CreateIndex
CREATE INDEX "PincodeCity_retryAt_idx" ON "PincodeCity"("retryAt");

-- CreateIndex
CREATE UNIQUE INDEX "SavedAudience_name_key" ON "SavedAudience"("name");

-- CreateIndex
CREATE INDEX "PushCampaign_status_scheduledFor_idx" ON "PushCampaign"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "PushCampaign_createdAt_idx" ON "PushCampaign"("createdAt");

-- CreateIndex
CREATE INDEX "PushCampaignDelivery_campaignId_status_idx" ON "PushCampaignDelivery"("campaignId", "status");

-- CreateIndex
CREATE INDEX "PushCampaignDelivery_userId_sentAt_idx" ON "PushCampaignDelivery"("userId", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushCampaignDelivery_campaignId_userId_key" ON "PushCampaignDelivery"("campaignId", "userId");

-- CreateIndex
CREATE INDEX "PushTicket_checkedAt_createdAt_idx" ON "PushTicket"("checkedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PushTicket_deliveryId_idx" ON "PushTicket"("deliveryId");

-- AddForeignKey
ALTER TABLE "NotificationConsentEvent" ADD CONSTRAINT "NotificationConsentEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushCampaignDelivery" ADD CONSTRAINT "PushCampaignDelivery_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "PushCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

