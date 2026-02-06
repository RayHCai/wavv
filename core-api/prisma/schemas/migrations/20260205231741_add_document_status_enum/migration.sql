-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'DELETING', 'DELETED');

-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADED';

-- Migrate existing documents to appropriate status based on current state
UPDATE "documents"
SET status =
  CASE
    WHEN "deletedAt" IS NOT NULL THEN 'DELETED'::DocumentStatus
    WHEN "ocrS3Key" IS NOT NULL THEN 'READY'::DocumentStatus
    ELSE 'UPLOADED'::DocumentStatus
  END;

-- CreateIndex
CREATE INDEX "documents_status_idx" ON "documents"("status");

-- CreateIndex
CREATE INDEX "documents_status_organizationId_idx" ON "documents"("status", "organizationId");
