ALTER TABLE "MultiRegionCampaign"
  ADD COLUMN "contactsPerRound" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN "roundCooldownMs" INTEGER NOT NULL DEFAULT 1800000,
  ADD COLUMN "currentRound" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "currentRegionIndex" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "roundStartedAt" TIMESTAMP(3),
  ADD COLUMN "roundFinishedAt" TIMESTAMP(3),
  ADD COLUMN "nextRoundAt" TIMESTAMP(3);

ALTER TABLE "MultiRegionContactTarget"
  ADD COLUMN "roundNumber" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "MultiRegionCampaignRegion" (
  "id" UUID NOT NULL,
  "campaignId" UUID NOT NULL,
  "regionNumber" INTEGER NOT NULL,
  "city" VARCHAR(200),
  "totalTargets" INTEGER NOT NULL DEFAULT 0,
  "processedTargets" INTEGER NOT NULL DEFAULT 0,
  "sentTargets" INTEGER NOT NULL DEFAULT 0,
  "failedTargets" INTEGER NOT NULL DEFAULT 0,
  "skippedTargets" INTEGER NOT NULL DEFAULT 0,
  "remainingTargets" INTEGER NOT NULL DEFAULT 0,
  "roundNumber" INTEGER NOT NULL DEFAULT 1,
  "roundSentCount" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "nextRoundAt" TIMESTAMP(3),
  "lastRoundStartedAt" TIMESTAMP(3),
  "lastRoundFinishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MultiRegionCampaignRegion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MultiRegionCampaignRegion_campaignId_regionNumber_key"
  ON "MultiRegionCampaignRegion"("campaignId", "regionNumber");
CREATE INDEX "MultiRegionCampaignRegion_campaignId_status_regionNumber_idx"
  ON "MultiRegionCampaignRegion"("campaignId", "status", "regionNumber");
ALTER TABLE "MultiRegionCampaignRegion"
  ADD CONSTRAINT "MultiRegionCampaignRegion_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "MultiRegionCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
