-- DropForeignKey
ALTER TABLE "agent_tasks" DROP CONSTRAINT "agent_tasks_conversationId_fkey";

-- AddForeignKey
ALTER TABLE "agent_tasks" ADD CONSTRAINT "agent_tasks_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
