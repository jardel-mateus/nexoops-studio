ALTER TABLE "MultiRegionContactTarget"
  ADD COLUMN "accountIdentityJid" VARCHAR(160);

ALTER TABLE "MultiRegionCampaignTarget"
  ADD COLUMN "accountIdentityJid" VARCHAR(160);

CREATE INDEX "MultiRegionContactTarget_instanceId_accountIdentityJid_idx"
  ON "MultiRegionContactTarget"("instanceId", "accountIdentityJid");

CREATE INDEX "MultiRegionCampaignTarget_instanceId_accountIdentityJid_idx"
  ON "MultiRegionCampaignTarget"("instanceId", "accountIdentityJid");
