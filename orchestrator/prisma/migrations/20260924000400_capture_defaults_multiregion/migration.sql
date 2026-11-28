ALTER TABLE "PromotionSourceMessage"
  ADD COLUMN "caption" TEXT,
  ADD COLUMN "senderJid" VARCHAR(128),
  ADD COLUMN "mediaMimeType" VARCHAR(120),
  ADD COLUMN "mediaFileName" VARCHAR(255),
  ADD COLUMN "mediaSizeBytes" INTEGER,
  ADD COLUMN "quotedMessageId" VARCHAR(128);

CREATE TABLE "InstanceDefaultGroup" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "groupId" VARCHAR(128) NOT NULL,
    "groupName" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InstanceDefaultGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MultiRegionCampaign" (
    "id" UUID NOT NULL,
    "createdBy" VARCHAR(128) NOT NULL,
    "template" TEXT NOT NULL,
    "link" VARCHAR(2048),
    "mediaData" BYTEA,
    "mediaMimeType" VARCHAR(120),
    "mediaFileName" VARCHAR(255),
    "intervalMs" INTEGER NOT NULL DEFAULT 30000,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "MultiRegionCampaign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MultiRegionCampaignTarget" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "groupId" VARCHAR(128) NOT NULL,
    "groupName" VARCHAR(200) NOT NULL,
    "renderedText" TEXT NOT NULL,
    "status" "GroupPublicationTargetStatus" NOT NULL DEFAULT 'DRAFT',
    "queuedAt" TIMESTAMP(3),
    "processingAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "providerMessageId" VARCHAR(128),
    "errorCode" VARCHAR(80),
    "errorDetail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MultiRegionCampaignTarget_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InstanceDefaultGroup_instanceId_groupId_key" ON "InstanceDefaultGroup"("instanceId", "groupId");
CREATE INDEX "InstanceDefaultGroup_instanceId_updatedAt_idx" ON "InstanceDefaultGroup"("instanceId", "updatedAt");
CREATE INDEX "MultiRegionCampaign_status_updatedAt_idx" ON "MultiRegionCampaign"("status", "updatedAt");
CREATE UNIQUE INDEX "MultiRegionCampaignTarget_providerMessageId_key" ON "MultiRegionCampaignTarget"("providerMessageId");
CREATE UNIQUE INDEX "MultiRegionCampaignTarget_campaignId_instanceId_groupId_key" ON "MultiRegionCampaignTarget"("campaignId", "instanceId", "groupId");
CREATE INDEX "MultiRegionCampaignTarget_campaignId_status_createdAt_idx" ON "MultiRegionCampaignTarget"("campaignId", "status", "createdAt");
CREATE INDEX "MultiRegionCampaignTarget_instanceId_status_createdAt_idx" ON "MultiRegionCampaignTarget"("instanceId", "status", "createdAt");

ALTER TABLE "InstanceDefaultGroup"
  ADD CONSTRAINT "InstanceDefaultGroup_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MultiRegionCampaignTarget"
  ADD CONSTRAINT "MultiRegionCampaignTarget_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "MultiRegionCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MultiRegionCampaignTarget"
  ADD CONSTRAINT "MultiRegionCampaignTarget_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
