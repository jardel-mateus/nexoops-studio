ALTER TABLE "Campaign" ADD COLUMN "mediaData" BYTEA;
ALTER TABLE "Campaign" ADD COLUMN "mediaMimeType" VARCHAR(120);
ALTER TABLE "Campaign" ADD COLUMN "mediaFileName" VARCHAR(255);
