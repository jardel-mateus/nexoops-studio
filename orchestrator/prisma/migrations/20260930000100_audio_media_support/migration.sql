ALTER TABLE "Campaign" ADD COLUMN "mediaKind" VARCHAR(16);
ALTER TABLE "Campaign" ADD COLUMN "audioMode" VARCHAR(16);

ALTER TABLE "MultiRegionCampaign" ADD COLUMN "mediaKind" VARCHAR(16);
ALTER TABLE "MultiRegionCampaign" ADD COLUMN "audioMode" VARCHAR(16);

ALTER TABLE "GroupPublication" ADD COLUMN "mediaKind" VARCHAR(16);
ALTER TABLE "GroupPublication" ADD COLUMN "audioMode" VARCHAR(16);
