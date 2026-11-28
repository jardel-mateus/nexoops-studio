ALTER TABLE "PromotionSourceMessage"
  ADD COLUMN "accountIdentityJid" VARCHAR(160);

CREATE INDEX "PromotionSourceMessage_instanceId_accountIdentityJid_groupId_messageTimestamp_idx"
  ON "PromotionSourceMessage"("instanceId", "accountIdentityJid", "groupId", "messageTimestamp");
