ALTER TABLE "AuditLog"
  ADD COLUMN "multiRegionCampaignId" UUID;

ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_multiRegionCampaignId_fkey"
  FOREIGN KEY ("multiRegionCampaignId")
  REFERENCES "MultiRegionCampaign"("id")
  ON DELETE SET NULL
  ON UPDATE CASCADE;

CREATE INDEX "AuditLog_multiRegionCampaignId_createdAt_idx"
  ON "AuditLog"("multiRegionCampaignId", "createdAt");
