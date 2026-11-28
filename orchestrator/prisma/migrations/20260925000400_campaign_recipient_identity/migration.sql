DROP INDEX IF EXISTS "CampaignRecipient_campaignId_contactId_key";

CREATE UNIQUE INDEX "CampaignRecipient_campaignId_instanceId_contactId_key"
ON "CampaignRecipient"("campaignId", "instanceId", "contactId");
