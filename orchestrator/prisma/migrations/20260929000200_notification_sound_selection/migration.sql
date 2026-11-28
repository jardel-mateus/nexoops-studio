ALTER TABLE "Instance"
  ADD COLUMN "notificationSound" VARCHAR(32) NOT NULL DEFAULT 'soft';

UPDATE "Instance"
SET "notificationSound" = CASE
  WHEN "notifySoundProfile" IN ('soft', 'classic', 'digital', 'double', 'crystal', 'pop', 'bell', 'pulse', 'disabled')
    THEN "notifySoundProfile"
  ELSE 'soft'
END;

ALTER TABLE "Instance"
  ADD CONSTRAINT "Instance_notificationSound_check"
  CHECK ("notificationSound" IN ('soft', 'classic', 'digital', 'double', 'crystal', 'pop', 'bell', 'pulse', 'disabled'));
