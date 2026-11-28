ALTER TABLE "InboundMessage"
ADD COLUMN IF NOT EXISTS "mediaSizeBytes" INTEGER,
ADD COLUMN IF NOT EXISTS "mediaStorageKey" VARCHAR(80),
ADD COLUMN IF NOT EXISTS "mediaAvailable" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE "InboundMessage"
SET "mediaAvailable" = TRUE
WHERE "mediaData" IS NOT NULL;

ALTER TABLE "PromotionSourceMessage"
ADD COLUMN IF NOT EXISTS "mediaStorageKey" VARCHAR(80),
ADD COLUMN IF NOT EXISTS "mediaMetadata" JSONB,
ADD COLUMN IF NOT EXISTS "mediaAvailable" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE "PromotionSourceMessage"
SET "mediaAvailable" = TRUE
WHERE "mediaData" IS NOT NULL;
