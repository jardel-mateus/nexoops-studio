-- Additive identity tracking. Existing Baileys auth and contacts remain untouched.
ALTER TABLE "Instance" ADD COLUMN "connectedAccountJid" VARCHAR(160);
ALTER TABLE "Instance" ADD COLUMN "connectedAccountPhone" VARCHAR(32);

ALTER TABLE "RecipientListMember" ADD COLUMN "source" VARCHAR(32) NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "RecipientListMember" ADD COLUMN "sourceAccountJid" VARCHAR(160);
CREATE INDEX "RecipientListMember_source_sourceAccountJid_idx" ON "RecipientListMember"("source", "sourceAccountJid");
