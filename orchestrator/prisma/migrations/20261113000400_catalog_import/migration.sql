-- Nexo Studio: catalog import from public store links and spreadsheets.
CREATE TABLE IF NOT EXISTS "CatalogSource" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "url" TEXT,
    "marginPercent" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "rounding" VARCHAR(8) NOT NULL DEFAULT 'NONE',
    "autoSync" BOOLEAN NOT NULL DEFAULT false,
    "lastRunAt" TIMESTAMP(3),
    "lastStatus" VARCHAR(16),
    "lastMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CatalogSource_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "sourceId" UUID;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "sourceKey" VARCHAR(300);
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "basePrice" DECIMAL(12,2);
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "lockedFields" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "lastSyncedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "Product_sourceId_sourceKey_key" ON "Product"("sourceId", "sourceKey");

DO $$ BEGIN
  ALTER TABLE "Product" ADD CONSTRAINT "Product_sourceId_fkey"
    FOREIGN KEY ("sourceId") REFERENCES "CatalogSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
