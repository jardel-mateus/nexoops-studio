CREATE TABLE IF NOT EXISTS "IntegrationSetting" (
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IntegrationSetting_pkey" PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS "GoogleContactsLink" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "accountIdentityJid" VARCHAR(160) NOT NULL,
    "googleEmail" VARCHAR(200),
    "refreshToken" JSONB NOT NULL,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GoogleContactsLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GoogleContactsLink_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "GoogleContactsLink_instanceId_accountIdentityJid_key"
    ON "GoogleContactsLink"("instanceId", "accountIdentityJid");
