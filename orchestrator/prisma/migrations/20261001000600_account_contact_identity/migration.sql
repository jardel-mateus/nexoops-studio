CREATE TABLE "AccountContactIdentity" (
  "id" UUID NOT NULL,
  "instanceId" UUID NOT NULL,
  "accountIdentityJid" VARCHAR(160) NOT NULL,
  "canonicalJid" VARCHAR(160) NOT NULL,
  "phoneE164" VARCHAR(20),
  "displayName" VARCHAR(120),
  "avatarUrl" TEXT,
  "nameSource" VARCHAR(32),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AccountContactIdentity_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccountContactIdentity_instanceId_accountIdentityJid_canonicalJid_key"
  ON "AccountContactIdentity"("instanceId", "accountIdentityJid", "canonicalJid");
CREATE INDEX "AccountContactIdentity_instanceId_accountIdentityJid_phoneE164_idx"
  ON "AccountContactIdentity"("instanceId", "accountIdentityJid", "phoneE164");
ALTER TABLE "AccountContactIdentity"
  ADD CONSTRAINT "AccountContactIdentity_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed only the account currently attached to each slot. Existing session
-- catalogs are provider data; global Contact names remain a later fallback.
INSERT INTO "AccountContactIdentity" (
  "id", "instanceId", "accountIdentityJid", "canonicalJid", "phoneE164",
  "displayName", "nameSource", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid(),
  wc."instanceId",
  i."connectedAccountJid",
  lower(regexp_replace(wc."jid", ':[0-9]+(?=@)', '', 'g')),
  wc."phoneE164",
  wc."displayName",
  wc."source",
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "WhatsAppContact" wc
JOIN "Instance" i ON i."id" = wc."instanceId"
WHERE i."connectedAccountJid" IS NOT NULL
  AND wc."enabled" = true
  AND wc."displayName" IS NOT NULL
  AND btrim(wc."displayName") <> ''
  AND lower(btrim(wc."displayName")) <> lower(btrim(coalesce(i."connectedAccountName", i."accountName", '')))
ON CONFLICT ("instanceId", "accountIdentityJid", "canonicalJid") DO UPDATE
SET "phoneE164" = COALESCE(EXCLUDED."phoneE164", "AccountContactIdentity"."phoneE164"),
    "displayName" = CASE
      WHEN "AccountContactIdentity"."displayName" IS NULL OR btrim("AccountContactIdentity"."displayName") = ''
      THEN EXCLUDED."displayName"
      ELSE "AccountContactIdentity"."displayName"
    END,
    "nameSource" = COALESCE("AccountContactIdentity"."nameSource", EXCLUDED."nameSource"),
    "updatedAt" = CURRENT_TIMESTAMP;
