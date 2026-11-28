ALTER TABLE "WhatsAppContact"
ADD COLUMN "sourceAccountJid" VARCHAR(160);

CREATE INDEX "WhatsAppContact_instanceId_sourceAccountJid_enabled_lastSeenAt_idx"
ON "WhatsAppContact"("instanceId", "sourceAccountJid", "enabled", "lastSeenAt");
