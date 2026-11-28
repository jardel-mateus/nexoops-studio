CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "InstanceStatus" AS ENUM ('PROVISIONING', 'CONNECTING', 'QR_REQUIRED', 'READY', 'PAUSED', 'STOPPED', 'DEGRADED', 'LOGGED_OUT');
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'RUNNING', 'PAUSED', 'COMPLETED', 'STOPPED');
CREATE TYPE "RecipientStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'RETRYABLE', 'FAILED', 'SKIPPED', 'UNKNOWN');
CREATE TYPE "ConsentStatus" AS ENUM ('OPTED_IN', 'PENDING', 'OPTED_OUT');
CREATE TYPE "LogLevel" AS ENUM ('DEBUG', 'INFO', 'WARN', 'ERROR');

-- Connection topology, leases and encrypted-transport state.
CREATE TABLE "Instance" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "region" VARCHAR(32) NOT NULL,
    "status" "InstanceStatus" NOT NULL DEFAULT 'PROVISIONING',
    "phoneNumber" VARCHAR(32),
    "maxDailyMessages" INTEGER NOT NULL DEFAULT 250,
    "minBatchDelayMs" INTEGER NOT NULL DEFAULT 15000,
    "maxBatchDelayMs" INTEGER NOT NULL DEFAULT 45000,
    "leaseOwner" VARCHAR(128),
    "leaseExpiresAt" TIMESTAMP(3),
    "lastConnectedAt" TIMESTAMP(3),
    "lastDisconnectedAt" TIMESTAMP(3),
    "latencyEwmaMs" INTEGER,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Instance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SessionAuthState" (
    "instanceId" UUID NOT NULL,
    "credentials" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SessionAuthState_pkey" PRIMARY KEY ("instanceId")
);

CREATE TABLE "SessionAuthKey" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "category" VARCHAR(64) NOT NULL,
    "keyId" VARCHAR(256) NOT NULL,
    "value" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SessionAuthKey_pkey" PRIMARY KEY ("id")
);

-- Consent-aware recipients and campaign execution state.
CREATE TABLE "Contact" (
    "id" UUID NOT NULL,
    "externalRef" VARCHAR(128),
    "phoneE164" VARCHAR(20) NOT NULL,
    "firstName" VARCHAR(120),
    "locale" VARCHAR(16),
    "region" VARCHAR(32),
    "consentStatus" "ConsentStatus" NOT NULL DEFAULT 'PENDING',
    "optedInAt" TIMESTAMP(3),
    "optedOutAt" TIMESTAMP(3),
    "preferredInstanceId" UUID,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RecipientList" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RecipientList_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RecipientListMember" (
    "listId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecipientListMember_pkey" PRIMARY KEY ("listId", "contactId")
);

CREATE TABLE "Campaign" (
    "id" UUID NOT NULL,
    "recipientListId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "template" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "batchSize" INTEGER NOT NULL DEFAULT 5,
    "minBatchDelayMs" INTEGER NOT NULL DEFAULT 15000,
    "maxBatchDelayMs" INTEGER NOT NULL DEFAULT 45000,
    "scheduledAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CampaignRecipient" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "status" "RecipientStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "failureCode" VARCHAR(80),
    "failureDetail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CampaignRecipient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Checkpoint" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "lastProcessedOrdinal" INTEGER NOT NULL DEFAULT 0,
    "lastRecipientId" UUID,
    "lastBatchAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Checkpoint_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MessageLog" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "recipientId" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "renderedText" TEXT NOT NULL,
    "providerMessageId" VARCHAR(128),
    "transportStatus" VARCHAR(32) NOT NULL,
    "errorCode" VARCHAR(80),
    "errorDetail" TEXT,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MessageLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "level" "LogLevel" NOT NULL DEFAULT 'INFO',
    "event" VARCHAR(100) NOT NULL,
    "instanceId" UUID,
    "campaignId" UUID,
    "correlationId" VARCHAR(128),
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Instance_name_key" ON "Instance"("name");
CREATE UNIQUE INDEX "Instance_phoneNumber_key" ON "Instance"("phoneNumber");
CREATE INDEX "Instance_region_status_idx" ON "Instance"("region", "status");
CREATE INDEX "Instance_leaseExpiresAt_idx" ON "Instance"("leaseExpiresAt");
CREATE UNIQUE INDEX "SessionAuthKey_instanceId_category_keyId_key" ON "SessionAuthKey"("instanceId", "category", "keyId");
CREATE INDEX "SessionAuthKey_instanceId_category_idx" ON "SessionAuthKey"("instanceId", "category");
CREATE UNIQUE INDEX "Contact_externalRef_key" ON "Contact"("externalRef");
CREATE UNIQUE INDEX "Contact_phoneE164_key" ON "Contact"("phoneE164");
CREATE INDEX "Contact_region_consentStatus_idx" ON "Contact"("region", "consentStatus");
CREATE INDEX "Contact_preferredInstanceId_idx" ON "Contact"("preferredInstanceId");
CREATE UNIQUE INDEX "RecipientList_name_key" ON "RecipientList"("name");
CREATE INDEX "RecipientListMember_contactId_idx" ON "RecipientListMember"("contactId");
CREATE INDEX "Campaign_status_scheduledAt_idx" ON "Campaign"("status", "scheduledAt");
CREATE INDEX "Campaign_recipientListId_status_idx" ON "Campaign"("recipientListId", "status");
CREATE UNIQUE INDEX "CampaignRecipient_campaignId_contactId_key" ON "CampaignRecipient"("campaignId", "contactId");
CREATE UNIQUE INDEX "CampaignRecipient_campaignId_ordinal_key" ON "CampaignRecipient"("campaignId", "ordinal");
CREATE INDEX "CampaignRecipient_campaignId_instanceId_status_ordinal_idx" ON "CampaignRecipient"("campaignId", "instanceId", "status", "ordinal");
CREATE INDEX "CampaignRecipient_status_lockedAt_idx" ON "CampaignRecipient"("status", "lockedAt");
CREATE UNIQUE INDEX "Checkpoint_campaignId_instanceId_key" ON "Checkpoint"("campaignId", "instanceId");
CREATE UNIQUE INDEX "MessageLog_idempotencyKey_key" ON "MessageLog"("idempotencyKey");
CREATE UNIQUE INDEX "MessageLog_providerMessageId_key" ON "MessageLog"("providerMessageId");
CREATE INDEX "MessageLog_campaignId_instanceId_createdAt_idx" ON "MessageLog"("campaignId", "instanceId", "createdAt");
CREATE INDEX "MessageLog_recipientId_transportStatus_idx" ON "MessageLog"("recipientId", "transportStatus");
CREATE INDEX "AuditLog_instanceId_createdAt_idx" ON "AuditLog"("instanceId", "createdAt");
CREATE INDEX "AuditLog_campaignId_createdAt_idx" ON "AuditLog"("campaignId", "createdAt");
CREATE INDEX "AuditLog_event_createdAt_idx" ON "AuditLog"("event", "createdAt");

ALTER TABLE "SessionAuthState" ADD CONSTRAINT "SessionAuthState_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SessionAuthKey" ADD CONSTRAINT "SessionAuthKey_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_preferredInstanceId_fkey" FOREIGN KEY ("preferredInstanceId") REFERENCES "Instance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RecipientListMember" ADD CONSTRAINT "RecipientListMember_listId_fkey" FOREIGN KEY ("listId") REFERENCES "RecipientList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecipientListMember" ADD CONSTRAINT "RecipientListMember_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_recipientListId_fkey" FOREIGN KEY ("recipientListId") REFERENCES "RecipientList"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Checkpoint" ADD CONSTRAINT "Checkpoint_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Checkpoint" ADD CONSTRAINT "Checkpoint_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MessageLog" ADD CONSTRAINT "MessageLog_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MessageLog" ADD CONSTRAINT "MessageLog_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "CampaignRecipient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MessageLog" ADD CONSTRAINT "MessageLog_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;
