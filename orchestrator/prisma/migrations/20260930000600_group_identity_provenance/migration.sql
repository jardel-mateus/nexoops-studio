ALTER TABLE "InstanceDefaultGroup" ADD COLUMN "sourceAccountJid" VARCHAR(160);
ALTER TABLE "InstanceMonitoredGroup" ADD COLUMN "sourceAccountJid" VARCHAR(160);

CREATE INDEX "InstanceDefaultGroup_instanceId_sourceAccountJid_idx"
  ON "InstanceDefaultGroup"("instanceId", "sourceAccountJid");
CREATE INDEX "InstanceMonitoredGroup_instanceId_sourceAccountJid_idx"
  ON "InstanceMonitoredGroup"("instanceId", "sourceAccountJid");
