-- Address S3: optional detail fields. Additive only: no defaults, no backfill, nothing dropped.
ALTER TABLE "Address" ADD COLUMN "label" TEXT;
ALTER TABLE "Address" ADD COLUMN "house" TEXT;
ALTER TABLE "Address" ADD COLUMN "street" TEXT;
ALTER TABLE "Address" ADD COLUMN "landmark" TEXT;
ALTER TABLE "Address" ADD COLUMN "formattedAddress" TEXT;
