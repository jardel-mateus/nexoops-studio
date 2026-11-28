CREATE TABLE "InboxPin" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "accountIdentityJid" VARCHAR(160) NOT NULL,
    "targetKind" VARCHAR(16) NOT NULL,
    "targetJid" VARCHAR(160) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxPin_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InboxPin_instanceId_accountIdentityJid_targetKind_targetJid_key"
ON "InboxPin"("instanceId", "accountIdentityJid", "targetKind", "targetJid");

CREATE INDEX "InboxPin_instanceId_accountIdentityJid_targetKind_createdAt_idx"
ON "InboxPin"("instanceId", "accountIdentityJid", "targetKind", "createdAt");

ALTER TABLE "InboxPin"
ADD CONSTRAINT "InboxPin_instanceId_fkey"
FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
