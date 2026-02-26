-- CreateEnum
CREATE TYPE "ApprovalRole" AS ENUM ('NONE', 'PREPARER', 'REVIEWER');

-- AlterTable: Add approval workflow columns to custom_fields
ALTER TABLE "custom_fields" ADD COLUMN "multiple" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "custom_fields" ADD COLUMN "approvalRole" "ApprovalRole" NOT NULL DEFAULT 'NONE';
ALTER TABLE "custom_fields" ADD COLUMN "reviewerOrder" INTEGER;
