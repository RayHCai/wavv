/*
  Warnings:

  - You are about to drop the column `status` on the `selected_sharepoint_sites` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "selected_sharepoint_sites_status_idx";

-- AlterTable
ALTER TABLE "selected_sharepoint_sites" DROP COLUMN "status";

-- DropEnum
DROP TYPE "SharePointSiteStatus";
