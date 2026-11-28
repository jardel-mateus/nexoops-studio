-- Inbox and quick replies are additive; existing campaigns and contacts are untouched.
CREATE TYPE "QuickReplyScope" AS ENUM ('GLOBAL', 'INSTANCE');

CREATE TABLE "Conversation" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "contactJid" VARCHAR(160) NOT NULL,
    "contactId" UUID,
    "lastMessageAt" TIMESTAMP(3),
    "lastText" TEXT,
    "unreadCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InboundMessage" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "contactId" UUID,
    "providerMessageId" VARCHAR(128) NOT NULL,
    "contactJid" VARCHAR(160) NOT NULL,
    "groupJid" VARCHAR(160),
    "groupName" VARCHAR(200),
    "senderJid" VARCHAR(160),
    "fromMe" BOOLEAN NOT NULL DEFAULT false,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "messageType" VARCHAR(32) NOT NULL,
    "text" TEXT,
    "caption" TEXT,
    "mediaMetadata" JSONB,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InboundMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "QuickReply" (
    "id" UUID NOT NULL,
    "instanceId" UUID,
    "scope" "QuickReplyScope" NOT NULL DEFAULT 'GLOBAL',
    "name" VARCHAR(120) NOT NULL,
    "text" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "QuickReply_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Conversation_instanceId_contactJid_key" ON "Conversation"("instanceId", "contactJid");
CREATE INDEX "Conversation_instanceId_unreadCount_lastMessageAt_idx" ON "Conversation"("instanceId", "unreadCount", "lastMessageAt");
CREATE UNIQUE INDEX "InboundMessage_instanceId_providerMessageId_key" ON "InboundMessage"("instanceId", "providerMessageId");
CREATE INDEX "InboundMessage_conversationId_timestamp_idx" ON "InboundMessage"("conversationId", "timestamp");
CREATE INDEX "InboundMessage_instanceId_readAt_timestamp_idx" ON "InboundMessage"("instanceId", "readAt", "timestamp");
CREATE INDEX "QuickReply_instanceId_active_sortOrder_idx" ON "QuickReply"("instanceId", "active", "sortOrder");

ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InboundMessage" ADD CONSTRAINT "InboundMessage_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InboundMessage" ADD CONSTRAINT "InboundMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InboundMessage" ADD CONSTRAINT "InboundMessage_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "QuickReply" ADD CONSTRAINT "QuickReply_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
