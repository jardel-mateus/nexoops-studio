CREATE TABLE "InboxFavorite" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "accountIdentityJid" VARCHAR(160) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "targetKey" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InboxFavorite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InboxFavorite_instanceId_accountIdentityJid_kind_targetKey_key"
  ON "InboxFavorite"("instanceId", "accountIdentityJid", "kind", "targetKey");

CREATE INDEX "InboxFavorite_instanceId_accountIdentityJid_kind_createdAt_idx"
  ON "InboxFavorite"("instanceId", "accountIdentityJid", "kind", "createdAt");

ALTER TABLE "InboxFavorite"
  ADD CONSTRAINT "InboxFavorite_instanceId_fkey"
  FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
