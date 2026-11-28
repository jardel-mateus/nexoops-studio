ALTER TABLE "Campaign"
ADD COLUMN "accountIdentityJid" VARCHAR(160);

CREATE INDEX "Campaign_targetInstanceId_accountIdentityJid_status_idx"
ON "Campaign"("targetInstanceId", "accountIdentityJid", "status");
