-- Scope operational notifications to the live WhatsApp identity as well as the slot.
-- Existing rows stay nullable until the reconciliation service can classify them
-- against the account that is currently live; this avoids assigning old-account
-- unread state to a newly authenticated account.
ALTER TABLE "OperationalNotification"
  ADD COLUMN "accountIdentityJid" VARCHAR(160);

DROP INDEX "OperationalNotification_instanceId_sourceType_conversationKey_key";

CREATE UNIQUE INDEX "OperationalNotification_instanceId_accountIdentityJid_sourceType_conversationKey_key"
  ON "OperationalNotification"("instanceId", "accountIdentityJid", "sourceType", "conversationKey");
