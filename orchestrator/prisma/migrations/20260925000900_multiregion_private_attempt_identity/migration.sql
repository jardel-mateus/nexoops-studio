ALTER TYPE "CampaignStatus" ADD VALUE IF NOT EXISTS 'PARTIAL';

ALTER TABLE "MultiRegionCampaign" ALTER COLUMN "intervalMs" SET DEFAULT 5000;

ALTER TABLE "MultiRegionContactTarget"
  ADD COLUMN "recipientIdentity" VARCHAR(160),
  ADD COLUMN "canonicalJid" VARCHAR(160),
  ADD COLUMN "pnJid" VARCHAR(160),
  ADD COLUMN "lid" VARCHAR(160),
  ADD COLUMN "resolvedSendJid" VARCHAR(160),
  ADD COLUMN "resolutionSource" VARCHAR(32),
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "startedAt" TIMESTAMP(3),
  ADD COLUMN "lastError" TEXT;
