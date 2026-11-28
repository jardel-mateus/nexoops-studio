ALTER TABLE "Instance"
  ADD COLUMN "notifySoundProfile" VARCHAR(32) NOT NULL DEFAULT 'soft',
  ADD COLUMN "notifySoundVolume" INTEGER NOT NULL DEFAULT 45;

ALTER TABLE "Instance"
  ADD CONSTRAINT "Instance_notifySoundProfile_check"
  CHECK ("notifySoundProfile" IN ('soft', 'classic', 'digital', 'double', 'crystal', 'pop', 'bell', 'pulse', 'disabled')),
  ADD CONSTRAINT "Instance_notifySoundVolume_check"
  CHECK ("notifySoundVolume" BETWEEN 0 AND 100);
