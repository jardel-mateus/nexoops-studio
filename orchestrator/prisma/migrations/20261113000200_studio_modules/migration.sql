-- Nexo Studio optional modules: CRM, catalog, quotes/orders, 24h attendance.
CREATE TABLE IF NOT EXISTS "CrmStage" (
    "id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "color" VARCHAR(16),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "outcome" VARCHAR(8),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmStage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CrmStage_sortOrder_idx" ON "CrmStage"("sortOrder");

CREATE TABLE IF NOT EXISTS "CrmCard" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "contactJid" VARCHAR(160) NOT NULL,
    "conversationId" UUID,
    "name" VARCHAR(160) NOT NULL,
    "phone" VARCHAR(32),
    "email" VARCHAR(160),
    "stageId" UUID,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "value" DECIMAL(12,2),
    "assignee" VARCHAR(80),
    "notes" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmCard_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CrmCard_instanceId_contactJid_key" ON "CrmCard"("instanceId", "contactJid");
CREATE INDEX IF NOT EXISTS "CrmCard_stageId_sortOrder_idx" ON "CrmCard"("stageId", "sortOrder");
CREATE INDEX IF NOT EXISTS "CrmCard_instanceId_lastActivityAt_idx" ON "CrmCard"("instanceId", "lastActivityAt");
DO $$ BEGIN
  ALTER TABLE "CrmCard" ADD CONSTRAINT "CrmCard_stageId_fkey"
    FOREIGN KEY ("stageId") REFERENCES "CrmStage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "Product" (
    "id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "sku" VARCHAR(60),
    "category" VARCHAR(80),
    "price" DECIMAL(12,2) NOT NULL,
    "unit" VARCHAR(20),
    "imageData" BYTEA,
    "imageMime" VARCHAR(60),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Product_active_category_idx" ON "Product"("active", "category");

CREATE TABLE IF NOT EXISTS "SalesOrder" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "instanceId" UUID,
    "conversationId" UUID,
    "contactJid" VARCHAR(160),
    "customerName" VARCHAR(160) NOT NULL,
    "customerPhone" VARCHAR(32),
    "status" VARCHAR(16) NOT NULL DEFAULT 'QUOTE',
    "items" JSONB NOT NULL,
    "discount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "shipping" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "notes" TEXT,
    "validUntil" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SalesOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SalesOrder_number_key" ON "SalesOrder"("number");
CREATE INDEX IF NOT EXISTS "SalesOrder_status_createdAt_idx" ON "SalesOrder"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "SalesOrder_instanceId_contactJid_idx" ON "SalesOrder"("instanceId", "contactJid");

CREATE TABLE IF NOT EXISTS "AttendanceState" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "contactJid" VARCHAR(160) NOT NULL,
    "mode" VARCHAR(8) NOT NULL DEFAULT 'BOT',
    "menuNode" VARCHAR(40),
    "lastBotAt" TIMESTAMP(3),
    "humanSince" TIMESTAMP(3),
    "lastSeenMessageAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttendanceState_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceState_instanceId_contactJid_key" ON "AttendanceState"("instanceId", "contactJid");
CREATE INDEX IF NOT EXISTS "AttendanceState_instanceId_mode_idx" ON "AttendanceState"("instanceId", "mode");
