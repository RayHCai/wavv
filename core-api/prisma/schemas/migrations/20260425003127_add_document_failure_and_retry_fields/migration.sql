-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "failureDetails" JSONB,
ADD COLUMN     "failureMessage" TEXT,
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "retryCount" INTEGER NOT NULL DEFAULT 0;
