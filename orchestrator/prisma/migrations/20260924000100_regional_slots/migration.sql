-- Regional slots are nullable for backward compatibility with pre-existing instances.
CREATE TYPE "InstanceSlot" AS ENUM ('A', 'B');

ALTER TABLE "Instance"
  ADD COLUMN "regionNumber" INTEGER,
  ADD COLUMN "slot" "InstanceSlot",
  ADD COLUMN "code" VARCHAR(3),
  ADD COLUMN "city" VARCHAR(100),
  ADD COLUMN "displayName" VARCHAR(140),
  ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lastActivityAt" TIMESTAMP(3);

ALTER TABLE "RecipientList"
  ADD COLUMN "instanceId" UUID;

ALTER TABLE "Campaign"
  ADD COLUMN "targetInstanceId" UUID;

CREATE UNIQUE INDEX "Instance_code_key" ON "Instance"("code");
CREATE UNIQUE INDEX "Instance_regionNumber_slot_key" ON "Instance"("regionNumber", "slot");
CREATE INDEX "Instance_regionNumber_slot_idx" ON "Instance"("regionNumber", "slot");
CREATE INDEX "Instance_city_enabled_idx" ON "Instance"("city", "enabled");
CREATE INDEX "Instance_enabled_status_idx" ON "Instance"("enabled", "status");
CREATE UNIQUE INDEX "RecipientList_instanceId_key" ON "RecipientList"("instanceId");
CREATE INDEX "Campaign_targetInstanceId_status_idx" ON "Campaign"("targetInstanceId", "status");

ALTER TABLE "RecipientList"
  ADD CONSTRAINT "RecipientList_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Campaign"
  ADD CONSTRAINT "Campaign_targetInstanceId_fkey"
  FOREIGN KEY ("targetInstanceId") REFERENCES "Instance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
