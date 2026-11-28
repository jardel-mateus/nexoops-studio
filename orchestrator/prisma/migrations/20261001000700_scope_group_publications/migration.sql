ALTER TABLE "GroupPublication"
  ADD COLUMN "accountIdentityJid" VARCHAR(160);

CREATE INDEX "GroupPublication_instanceId_accountIdentityJid_createdAt_idx"
  ON "GroupPublication"("instanceId", "accountIdentityJid", "createdAt");
