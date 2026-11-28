-- Alertas operacionais agrupados substituem a Inbox nesta versão sem remover seu histórico.
ALTER TABLE "Instance"
  ADD COLUMN "notifyPrivate" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "notifyMonitoredGroups" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "notifyToast" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "notifySound" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "InstanceMonitoredGroup" (
  "id" UUID NOT NULL,
  "instanceId" UUID NOT NULL,
  "groupId" VARCHAR(128) NOT NULL,
  "groupName" VARCHAR(200) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "InstanceMonitoredGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OperationalNotification" (
  "id" UUID NOT NULL,
  "instanceId" UUID NOT NULL,
  "sourceType" VARCHAR(16) NOT NULL,
  "conversationKey" VARCHAR(160) NOT NULL,
  "displayName" VARCHAR(200) NOT NULL,
  "preview" TEXT,
  "unreadCount" INTEGER NOT NULL DEFAULT 0,
  "lastMessageAt" TIMESTAMP(3) NOT NULL,
  "seenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OperationalNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InstanceMonitoredGroup_instanceId_groupId_key" ON "InstanceMonitoredGroup"("instanceId", "groupId");
CREATE INDEX "InstanceMonitoredGroup_instanceId_updatedAt_idx" ON "InstanceMonitoredGroup"("instanceId", "updatedAt");
CREATE UNIQUE INDEX "OperationalNotification_instanceId_sourceType_conversationKey_key" ON "OperationalNotification"("instanceId", "sourceType", "conversationKey");
CREATE INDEX "OperationalNotification_instanceId_unreadCount_lastMessageAt_idx" ON "OperationalNotification"("instanceId", "unreadCount", "lastMessageAt");

ALTER TABLE "InstanceMonitoredGroup"
  ADD CONSTRAINT "InstanceMonitoredGroup_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OperationalNotification"
  ADD CONSTRAINT "OperationalNotification_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Conserva os avisos privados já recebidos ao retirar a Inbox da interface.
INSERT INTO "OperationalNotification" (
  "id", "instanceId", "sourceType", "conversationKey", "displayName", "preview", "unreadCount", "lastMessageAt", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid(),
  c."instanceId",
  'PRIVATE',
  c."contactJid",
  COALESCE(NULLIF(BTRIM(ct."firstName"), ''), 'Contato'),
  c."lastText",
  c."unreadCount",
  COALESCE(c."lastMessageAt", c."updatedAt"),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Conversation" c
LEFT JOIN "Contact" ct ON ct."id" = c."contactId"
WHERE c."unreadCount" > 0
ON CONFLICT ("instanceId", "sourceType", "conversationKey") DO NOTHING;
