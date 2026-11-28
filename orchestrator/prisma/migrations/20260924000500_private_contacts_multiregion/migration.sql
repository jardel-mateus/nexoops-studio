CREATE TABLE "WhatsAppContact" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "jid" VARCHAR(160) NOT NULL,
    "phoneE164" VARCHAR(20),
    "displayName" VARCHAR(120),
    "avatarUrl" TEXT,
    "source" VARCHAR(32) NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "optInStatus" "ConsentStatus" NOT NULL DEFAULT 'PENDING',
    "metadata" JSONB,
    CONSTRAINT "WhatsAppContact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhatsAppContact_instanceId_jid_key" ON "WhatsAppContact"("instanceId", "jid");
CREATE INDEX "WhatsAppContact_instanceId_phoneE164_idx" ON "WhatsAppContact"("instanceId", "phoneE164");
CREATE INDEX "WhatsAppContact_instanceId_enabled_lastSeenAt_idx" ON "WhatsAppContact"("instanceId", "enabled", "lastSeenAt");
ALTER TABLE "WhatsAppContact" ADD CONSTRAINT "WhatsAppContact_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MultiRegionCampaign" ADD COLUMN "mode" VARCHAR(16) NOT NULL DEFAULT 'GROUPS';

CREATE TABLE "MultiRegionContactTarget" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "jid" VARCHAR(160) NOT NULL,
    "phoneE164" VARCHAR(20) NOT NULL,
    "renderedText" TEXT NOT NULL,
    "status" "GroupPublicationTargetStatus" NOT NULL DEFAULT 'DRAFT',
    "ordinal" INTEGER NOT NULL,
    "queuedAt" TIMESTAMP(3),
    "processingAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "providerMessageId" VARCHAR(128),
    "errorCode" VARCHAR(80),
    "errorDetail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MultiRegionContactTarget_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MultiRegionContactTarget_providerMessageId_key" ON "MultiRegionContactTarget"("providerMessageId");
CREATE UNIQUE INDEX "MultiRegionContactTarget_campaignId_instanceId_contactId_key" ON "MultiRegionContactTarget"("campaignId", "instanceId", "contactId");
CREATE INDEX "MultiRegionContactTarget_campaignId_instanceId_status_ordinal_idx" ON "MultiRegionContactTarget"("campaignId", "instanceId", "status", "ordinal");
ALTER TABLE "MultiRegionContactTarget" ADD CONSTRAINT "MultiRegionContactTarget_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MultiRegionCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MultiRegionContactTarget" ADD CONSTRAINT "MultiRegionContactTarget_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MultiRegionContactTarget" ADD CONSTRAINT "MultiRegionContactTarget_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
