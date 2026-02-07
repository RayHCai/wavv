-- AlterEnum: Add new failure status values to DocumentStatus
ALTER TYPE "DocumentStatus" ADD VALUE 'FAILED_CORRUPTED';
ALTER TYPE "DocumentStatus" ADD VALUE 'FAILED_UNSUPPORTED';
ALTER TYPE "DocumentStatus" ADD VALUE 'FAILED_TOO_LARGE';
ALTER TYPE "DocumentStatus" ADD VALUE 'FAILED_PROCESSING';
ALTER TYPE "DocumentStatus" ADD VALUE 'FAILED_EMBEDDING';

-- AlterTable: Add error handling fields to documents table
ALTER TABLE "documents" ADD COLUMN "failureReason" TEXT;
ALTER TABLE "documents" ADD COLUMN "failureMessage" TEXT;
ALTER TABLE "documents" ADD COLUMN "failureDetails" JSONB;
ALTER TABLE "documents" ADD COLUMN "failedAt" TIMESTAMP(3);
ALTER TABLE "documents" ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex: Add indexes for error tracking queries
CREATE INDEX "documents_failedAt_idx" ON "documents"("failedAt");
CREATE INDEX "documents_retryCount_idx" ON "documents"("retryCount");
