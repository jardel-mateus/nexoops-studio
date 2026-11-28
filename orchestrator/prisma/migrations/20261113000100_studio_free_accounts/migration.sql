-- Nexo Studio: free accounts and user-defined panels (containers).
ALTER TABLE "Instance" ALTER COLUMN "code" TYPE VARCHAR(16);

CREATE TABLE IF NOT EXISTS "Workspace" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "color" VARCHAR(16),
    "icon" VARCHAR(32),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "collapsed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Workspace_sortOrder_idx" ON "Workspace"("sortOrder");

ALTER TABLE "Instance" ADD COLUMN IF NOT EXISTS "workspaceId" UUID;
ALTER TABLE "Instance" ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Instance" ADD COLUMN IF NOT EXISTS "accentColor" VARCHAR(16);
ALTER TABLE "Instance" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Instance_workspaceId_sortOrder_idx" ON "Instance"("workspaceId", "sortOrder");

DO $$ BEGIN
  ALTER TABLE "Instance" ADD CONSTRAINT "Instance_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
