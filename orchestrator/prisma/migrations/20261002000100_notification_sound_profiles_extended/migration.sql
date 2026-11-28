-- Extend the persisted notification profile allow-list without changing any
-- notification rows or session state.
ALTER TABLE "Instance"
  DROP CONSTRAINT IF EXISTS "Instance_notifySoundProfile_check",
  DROP CONSTRAINT IF EXISTS "Instance_notificationSound_check";

ALTER TABLE "Instance"
  ADD CONSTRAINT "Instance_notifySoundProfile_check"
  CHECK ("notifySoundProfile" IN ('soft', 'classic', 'digital', 'double', 'crystal', 'pop', 'bell', 'pulse', 'ping', 'chime', 'drop', 'radar', 'knock', 'glass', 'disabled')),
  ADD CONSTRAINT "Instance_notificationSound_check"
  CHECK ("notificationSound" IN ('soft', 'classic', 'digital', 'double', 'crystal', 'pop', 'bell', 'pulse', 'ping', 'chime', 'drop', 'radar', 'knock', 'glass', 'disabled'));
