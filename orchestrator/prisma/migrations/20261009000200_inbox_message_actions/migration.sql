ALTER TABLE "InboundMessage"
  ADD COLUMN IF NOT EXISTS "reactionEmoji" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "deletedForEveryone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "InboundMessage_conversationId_deletedForEveryone_timestamp_idx"
  ON "InboundMessage" ("conversationId", "deletedForEveryone", "timestamp");

ALTER TABLE "PromotionSourceMessage"
  ADD COLUMN IF NOT EXISTS "reactionEmoji" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "deletedForEveryone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
