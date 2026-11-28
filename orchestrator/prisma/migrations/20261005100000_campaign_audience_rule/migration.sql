-- 1.0.2-final campaign audience rule (idempotent: the column may already exist).
ALTER TABLE "Instance"
  ADD COLUMN IF NOT EXISTS "campaignAudienceMode" VARCHAR(16) NOT NULL DEFAULT 'AUTO',
  ADD COLUMN IF NOT EXISTS "campaignAudienceMarker" VARCHAR(80);
