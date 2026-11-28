ALTER TABLE "MultiRegionCampaign"
  ADD COLUMN "accountIntervalMs" INTEGER NOT NULL DEFAULT 10000;

ALTER TABLE "MultiRegionContactTarget"
  ADD COLUMN "sequence" INTEGER NOT NULL DEFAULT 0;

WITH ordered AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY "campaignId"
           ORDER BY "createdAt" ASC, ordinal ASC, id ASC
         ) AS sequence
  FROM "MultiRegionContactTarget"
)
UPDATE "MultiRegionContactTarget" AS target
SET "sequence" = ordered.sequence
FROM ordered
WHERE target.id = ordered.id;

CREATE INDEX "MultiRegionContactTarget_campaignId_status_sequence_idx"
  ON "MultiRegionContactTarget"("campaignId", status, "sequence");
