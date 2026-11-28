-- Legacy rows without an account owner are retained for audit/history but are
-- explicitly removed from every operational snapshot.
UPDATE "WhatsAppContact"
SET enabled = false,
    metadata = COALESCE(metadata, '{}'::jsonb) || '{"legacyStatus":"LEGACY_UNCLASSIFIED"}'::jsonb
WHERE "sourceAccountJid" IS NULL;

UPDATE "RecipientListMember"
SET "campaignStatus" = 'CANDIDATE'::"CampaignContactStatus"
WHERE "sourceAccountJid" IS NULL
  AND "campaignStatus" = 'APPROVED'::"CampaignContactStatus";
