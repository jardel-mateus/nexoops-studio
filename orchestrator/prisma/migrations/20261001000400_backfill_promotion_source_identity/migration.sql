UPDATE "PromotionSourceMessage" AS message
SET "accountIdentityJid" = instance."connectedAccountJid"
FROM "Instance" AS instance
WHERE message."instanceId" = instance.id
  AND message."accountIdentityJid" IS NULL
  AND instance."connectedAccountJid" IS NOT NULL;
