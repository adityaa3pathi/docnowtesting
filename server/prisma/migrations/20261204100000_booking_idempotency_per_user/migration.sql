-- Lab and camp checkout idempotency, as in consult booking: a key belongs to one user, and the
-- booking remembers what it was asked for. Safe on existing data: keys unique across all users are
-- also unique per user. Old bookings keep a null requestHash and are matched as before.

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN "requestHash" TEXT;

-- DropIndex
DROP INDEX "Booking_idempotencyKey_key";

-- CreateIndex
CREATE UNIQUE INDEX "Booking_userId_idempotencyKey_key" ON "Booking"("userId", "idempotencyKey");
