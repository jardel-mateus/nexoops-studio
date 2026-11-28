-- Campaign audience decisions belong to the slot/list membership, not the global Contact row.
CREATE TYPE "CampaignContactStatus" AS ENUM ('CANDIDATE', 'APPROVED', 'EXCLUDED');

ALTER TABLE "RecipientListMember"
  ADD COLUMN "campaignStatus" "CampaignContactStatus" NOT NULL DEFAULT 'CANDIDATE';

-- Preserve the old explicit opt-in behavior only where an account-scoped membership
-- already existed. WhatsApp sync rows remain candidates and require operator review.
UPDATE "RecipientListMember" AS member
SET "campaignStatus" = 'APPROVED'
FROM "Contact" AS contact
WHERE contact."id" = member."contactId"
  AND member."sourceAccountJid" IS NOT NULL
  AND member."source" <> 'WHATSAPP_SYNC'
  AND contact."consentStatus" = 'OPTED_IN';

CREATE INDEX "RecipientListMember_listId_sourceAccountJid_campaignStatus_idx"
  ON "RecipientListMember"("listId", "sourceAccountJid", "campaignStatus");
