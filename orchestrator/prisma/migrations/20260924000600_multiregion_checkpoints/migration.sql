CREATE TABLE "MultiRegionCampaignCheckpoint" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "lastProcessedOrdinal" INTEGER NOT NULL DEFAULT 0,
    "lastBatchAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MultiRegionCampaignCheckpoint_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MultiRegionCampaignCheckpoint_campaignId_instanceId_key" ON "MultiRegionCampaignCheckpoint"("campaignId", "instanceId");
ALTER TABLE "MultiRegionCampaignCheckpoint" ADD CONSTRAINT "MultiRegionCampaignCheckpoint_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MultiRegionCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MultiRegionCampaignCheckpoint" ADD CONSTRAINT "MultiRegionCampaignCheckpoint_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
