ALTER TABLE "Instance"
  ADD COLUMN "accountName" VARCHAR(160),
  ADD COLUMN "connectionQr" TEXT,
  ADD COLUMN "qrUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "lastConnectionError" VARCHAR(500),
  ADD COLUMN "sourceGroupId" VARCHAR(128),
  ADD COLUMN "sourceGroupName" VARCHAR(200);

ALTER TABLE "Campaign"
  ADD COLUMN "sourceMessageId" UUID,
  ADD COLUMN "enableTextVariation" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "PromotionSourceMessage" (
  "id" UUID NOT NULL,
  "instanceId" UUID NOT NULL,
  "groupId" VARCHAR(128) NOT NULL,
  "groupName" VARCHAR(200),
  "providerMessageId" VARCHAR(128) NOT NULL,
  "messageTimestamp" TIMESTAMP(3) NOT NULL,
  "messageType" VARCHAR(32) NOT NULL,
  "preview" VARCHAR(500) NOT NULL,
  "textContent" TEXT,
  "hasMedia" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PromotionSourceMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PromotionSourceMessage_instanceId_providerMessageId_key"
  ON "PromotionSourceMessage"("instanceId", "providerMessageId");
CREATE INDEX "PromotionSourceMessage_instanceId_groupId_messageTimestamp_idx"
  ON "PromotionSourceMessage"("instanceId", "groupId", "messageTimestamp");
CREATE INDEX "Campaign_sourceMessageId_idx" ON "Campaign"("sourceMessageId");

ALTER TABLE "PromotionSourceMessage"
  ADD CONSTRAINT "PromotionSourceMessage_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Campaign"
  ADD CONSTRAINT "Campaign_sourceMessageId_fkey"
  FOREIGN KEY ("sourceMessageId") REFERENCES "PromotionSourceMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
