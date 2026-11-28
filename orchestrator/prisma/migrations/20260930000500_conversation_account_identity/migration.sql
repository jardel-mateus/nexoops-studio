-- Conversation ownership is tied to the live Nexo account, not only the slot.
-- Existing rows remain nullable and are intentionally not guessed or reassigned.
ALTER TABLE "Conversation"
  ADD COLUMN "accountIdentityJid" VARCHAR(160),
  ADD COLUMN "accountIdentityPhone" VARCHAR(20);

DROP INDEX "Conversation_instanceId_contactJid_key";

CREATE UNIQUE INDEX "Conversation_current_account_contact_key"
  ON "Conversation"("instanceId", "accountIdentityJid", "contactJid")
  WHERE "accountIdentityJid" IS NOT NULL;
