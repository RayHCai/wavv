-- AlterEnum
ALTER TYPE "DocumentSource" ADD VALUE 'AGENT';

-- DropForeignKey
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_organizationId_fkey";

-- AlterTable
ALTER TABLE "documents" ADD COLUMN     "agentTaskId" TEXT;

-- DropTable
DROP TABLE "subscriptions";

-- CreateIndex
CREATE UNIQUE INDEX "documents_agentTaskId_key" ON "documents"("agentTaskId");

-- CreateIndex
CREATE INDEX "documents_agentTaskId_idx" ON "documents"("agentTaskId");

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_agentTaskId_fkey" FOREIGN KEY ("agentTaskId") REFERENCES "agent_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
