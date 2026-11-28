CREATE TABLE IF NOT EXISTS "MessageAttachment" (
    "id" UUID NOT NULL,
    "ownerKind" VARCHAR(24) NOT NULL,
    "ownerId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "mimeType" VARCHAR(120) NOT NULL,
    "fileName" VARCHAR(255),
    "mediaKind" VARCHAR(16) NOT NULL,
    "audioMode" VARCHAR(8),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MessageAttachment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "MessageAttachment_ownerKind_ownerId_position_idx"
    ON "MessageAttachment"("ownerKind", "ownerId", "position");
