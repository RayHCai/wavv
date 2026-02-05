/*
  Warnings:

  - You are about to drop the column `status` on the `chats` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "chats_status_idx";

-- AlterTable
ALTER TABLE "chats" DROP COLUMN "status";

-- DropEnum
DROP TYPE "ChatStatus";
