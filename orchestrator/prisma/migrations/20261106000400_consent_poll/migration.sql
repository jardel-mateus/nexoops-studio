ALTER TABLE "MultiRegionCampaign" ADD COLUMN IF NOT EXISTS "askConsent" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "ConsentPoll" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "providerMessageId" VARCHAR(128) NOT NULL,
    "messageSecret" VARCHAR(64) NOT NULL,
    "answer" VARCHAR(8),
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ConsentPoll_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ConsentPoll_instanceId_providerMessageId_key" ON "ConsentPoll"("instanceId", "providerMessageId");
CREATE INDEX IF NOT EXISTS "ConsentPoll_contactId_createdAt_idx" ON "ConsentPoll"("contactId", "createdAt");
CREATE INDEX IF NOT EXISTS "ConsentPoll_campaignId_instanceId_idx" ON "ConsentPoll"("campaignId", "instanceId");
