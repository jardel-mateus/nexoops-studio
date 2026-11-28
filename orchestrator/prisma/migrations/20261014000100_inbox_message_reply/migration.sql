ALTER TABLE "InboundMessage"
  ADD COLUMN "quotedMessageId" VARCHAR(128);

CREATE INDEX "InboundMessage_conversationId_quotedMessageId_idx"
  ON "InboundMessage"("conversationId", "quotedMessageId");
