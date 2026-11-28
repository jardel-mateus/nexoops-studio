UPDATE "InstanceDefaultGroup" AS groups
SET "sourceAccountJid" = instance."connectedAccountJid"
FROM "Instance" AS instance
WHERE groups."instanceId" = instance.id
  AND groups."sourceAccountJid" IS NULL
  AND instance."connectedAccountJid" IS NOT NULL;
