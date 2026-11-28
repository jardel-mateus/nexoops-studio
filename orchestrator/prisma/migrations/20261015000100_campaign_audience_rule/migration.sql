-- Per-slot campaign audience rule used by the dashboard "Público da conta".
-- IF NOT EXISTS keeps this safe on databases that already received the
-- equivalent 1.0.2-final migration.
ALTER TABLE "Instance"
  ADD COLUMN IF NOT EXISTS "campaignAudienceMode" VARCHAR(16) NOT NULL DEFAULT 'AUTO',
  ADD COLUMN IF NOT EXISTS "campaignAudienceMarker" VARCHAR(80);
