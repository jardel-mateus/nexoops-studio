CREATE TYPE "GroupPublicationStatus" AS ENUM ('DRAFT', 'QUEUED', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED');
CREATE TYPE "GroupPublicationTargetStatus" AS ENUM ('DRAFT', 'QUEUED', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED');

CREATE TABLE "GroupPublication" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "createdBy" VARCHAR(128) NOT NULL,
    "template" TEXT NOT NULL,
    "link" VARCHAR(2048),
    "mediaData" BYTEA,
    "mediaMimeType" VARCHAR(120),
    "mediaFileName" VARCHAR(255),
    "status" "GroupPublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    CONSTRAINT "GroupPublication_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GroupPublicationTarget" (
    "id" UUID NOT NULL,
    "publicationId" UUID NOT NULL,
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
    CONSTRAINT "GroupPublicationTarget_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AuditLog" ADD COLUMN "groupPublicationId" UUID;

CREATE UNIQUE INDEX "GroupPublicationTarget_providerMessageId_key"
  ON "GroupPublicationTarget"("providerMessageId");
CREATE UNIQUE INDEX "GroupPublicationTarget_publicationId_groupId_key"
  ON "GroupPublicationTarget"("publicationId", "groupId");
CREATE INDEX "GroupPublication_instanceId_status_createdAt_idx"
  ON "GroupPublication"("instanceId", "status", "createdAt");
CREATE INDEX "GroupPublication_status_updatedAt_idx"
  ON "GroupPublication"("status", "updatedAt");
CREATE INDEX "GroupPublicationTarget_publicationId_status_createdAt_idx"
  ON "GroupPublicationTarget"("publicationId", "status", "createdAt");
CREATE INDEX "AuditLog_groupPublicationId_createdAt_idx"
  ON "AuditLog"("groupPublicationId", "createdAt");

ALTER TABLE "GroupPublication"
  ADD CONSTRAINT "GroupPublication_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupPublicationTarget"
  ADD CONSTRAINT "GroupPublicationTarget_publicationId_fkey"
  FOREIGN KEY ("publicationId") REFERENCES "GroupPublication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_groupPublicationId_fkey"
  FOREIGN KEY ("groupPublicationId") REFERENCES "GroupPublication"("id") ON DELETE SET NULL ON UPDATE CASCADE;
