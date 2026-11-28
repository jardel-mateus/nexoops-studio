CREATE TABLE IF NOT EXISTS "GroupReadState" (
    "id" UUID NOT NULL,
    "instanceId" UUID NOT NULL,
    "accountIdentityJid" VARCHAR(160) NOT NULL,
    "groupId" VARCHAR(128) NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GroupReadState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "GroupReadState_instanceId_accountIdentityJid_groupId_key"
    ON "GroupReadState"("instanceId", "accountIdentityJid", "groupId");
