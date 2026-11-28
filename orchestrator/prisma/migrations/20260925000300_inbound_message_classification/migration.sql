ALTER TABLE "InboundMessage" ADD COLUMN "remoteJid" VARCHAR(160);
ALTER TABLE "InboundMessage" ADD COLUMN "direction" VARCHAR(16) NOT NULL DEFAULT 'INCOMING';
ALTER TABLE "InboundMessage" ADD COLUMN "status" VARCHAR(24) NOT NULL DEFAULT 'RECEIVED';

UPDATE "InboundMessage" SET "remoteJid" = "contactJid" WHERE "remoteJid" IS NULL;

ALTER TABLE "InboundMessage" ALTER COLUMN "remoteJid" SET NOT NULL;
