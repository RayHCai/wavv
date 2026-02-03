/*
  Warnings:

  - You are about to drop the column `documentType` on the `documents` table. All the data in the column will be lost.
  - You are about to drop the column `status` on the `documents` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "ServiceJobStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED');

-- DropIndex
DROP INDEX "documents_status_idx";

-- AlterTable
ALTER TABLE "documents" DROP COLUMN "documentType",
DROP COLUMN "status";

-- DropEnum
DROP TYPE "DocumentStatus";

-- DropEnum
DROP TYPE "DocumentType";

-- CreateTable
CREATE TABLE "service_jobs" (
    "id" TEXT NOT NULL,
    "taskName" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "status" "ServiceJobStatus" NOT NULL DEFAULT 'PENDING',
    "triggeredBy" TEXT NOT NULL,
    "parentTaskId" TEXT,
    "organizationId" TEXT NOT NULL,
    "documentId" TEXT,
    "sharepointSiteId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "service_jobs_organizationId_idx" ON "service_jobs"("organizationId");

-- CreateIndex
CREATE INDEX "service_jobs_parentTaskId_idx" ON "service_jobs"("parentTaskId");

-- CreateIndex
CREATE INDEX "service_jobs_documentId_idx" ON "service_jobs"("documentId");

-- CreateIndex
CREATE INDEX "service_jobs_sharepointSiteId_idx" ON "service_jobs"("sharepointSiteId");

-- CreateIndex
CREATE INDEX "service_jobs_status_idx" ON "service_jobs"("status");

-- CreateIndex
CREATE INDEX "service_jobs_createdAt_idx" ON "service_jobs"("createdAt");

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "service_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_sharepointSiteId_fkey" FOREIGN KEY ("sharepointSiteId") REFERENCES "selected_sharepoint_sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;
