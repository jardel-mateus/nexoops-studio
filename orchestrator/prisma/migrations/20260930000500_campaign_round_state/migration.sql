-- Additive persisted round state. Existing campaigns retain their current batch behavior.
ALTER TABLE "Campaign" ADD COLUMN "roundCooldownMs" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Campaign" ADD COLUMN "roundNumber" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Campaign" ADD COLUMN "processedInRound" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Campaign" ADD COLUMN "roundStartedAt" TIMESTAMP(3);
ALTER TABLE "Campaign" ADD COLUMN "roundFinishedAt" TIMESTAMP(3);
ALTER TABLE "Campaign" ADD COLUMN "nextRoundAt" TIMESTAMP(3);
