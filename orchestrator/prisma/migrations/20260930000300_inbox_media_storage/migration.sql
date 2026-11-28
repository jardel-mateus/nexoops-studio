-- Additive media persistence for private conversations. Existing messages remain valid.
ALTER TABLE "InboundMessage" ADD COLUMN "mediaData" BYTEA;
ALTER TABLE "InboundMessage" ADD COLUMN "mediaMimeType" VARCHAR(120);
ALTER TABLE "InboundMessage" ADD COLUMN "mediaFileName" VARCHAR(255);
