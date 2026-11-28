-- Additive account identity metadata. Existing WhatsApp sessions and rows are preserved.
ALTER TABLE "Instance" ADD COLUMN "connectedAccountName" VARCHAR(160);
ALTER TABLE "Instance" ADD COLUMN "accountIdentityChangedAt" TIMESTAMP(3);
