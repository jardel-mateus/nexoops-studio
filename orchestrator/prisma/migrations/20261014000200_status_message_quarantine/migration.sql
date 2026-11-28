ALTER TABLE "InboundMessage" ADD COLUMN "isStatus" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "InboundMessage_instanceId_isStatus_timestamp_idx"
  ON "InboundMessage"("instanceId", "isStatus", "timestamp");
