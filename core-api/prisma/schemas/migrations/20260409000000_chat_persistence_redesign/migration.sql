-- Chat persistence redesign: AgentTask is the chat message.
--
-- Drops the legacy chat surface entirely (including the intermediate
-- ChatMessage table) and rebuilds around two ideas:
--   1. AgentTask IS the message. A conversation turn lives on one AgentTask
--      row — prompt, response (via AgentTaskResponse), and status are all
--      already there. We just add a nullable conversationId FK.
--   2. Citation is its own table, keyed by (agentTaskId, conversationId).
--      Queryable both ways: "all citations in conversation X" and "which
--      messages cite document Y".
--
-- Destructive — any existing chat data on prod will be lost. Intentional
-- per the redesign brief.

-- ─── Drop legacy chat surface ────────────────────────────────────────────────

DROP TABLE IF EXISTS "_ChatLinkedDocuments";
DROP TABLE IF EXISTS "chat_citations";
DROP TABLE IF EXISTS "chat_messages";
DROP TABLE IF EXISTS "chat_conversations";

ALTER TABLE "organizations" DROP COLUMN IF EXISTS "chatLimit";

-- ─── chat_conversations ──────────────────────────────────────────────────────

CREATE TABLE "chat_conversations" (
    "id" TEXT NOT NULL,
    "title" TEXT,
    "createdById" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_conversations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "chat_conversations_createdById_idx" ON "chat_conversations"("createdById");
CREATE INDEX "chat_conversations_organizationId_idx" ON "chat_conversations"("organizationId");

ALTER TABLE "chat_conversations"
    ADD CONSTRAINT "chat_conversations_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "chat_conversations"
    ADD CONSTRAINT "chat_conversations_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── agent_tasks.conversationId ──────────────────────────────────────────────

ALTER TABLE "agent_tasks"
    ADD COLUMN "conversationId" TEXT;

CREATE INDEX "agent_tasks_conversationId_idx" ON "agent_tasks"("conversationId");

ALTER TABLE "agent_tasks"
    ADD CONSTRAINT "agent_tasks_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "chat_conversations"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── citations ───────────────────────────────────────────────────────────────

CREATE TABLE "citations" (
    "id" TEXT NOT NULL,
    "agentTaskId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "chunkId" TEXT NOT NULL,
    "documentId" TEXT,
    "documentName" TEXT,
    "pageNumber" INTEGER,
    "snippet" TEXT,
    "score" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "citations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "citations_agentTaskId_idx" ON "citations"("agentTaskId");
CREATE INDEX "citations_conversationId_idx" ON "citations"("conversationId");
CREATE INDEX "citations_documentId_idx" ON "citations"("documentId");
CREATE INDEX "citations_chunkId_idx" ON "citations"("chunkId");

ALTER TABLE "citations"
    ADD CONSTRAINT "citations_agentTaskId_fkey"
    FOREIGN KEY ("agentTaskId") REFERENCES "agent_tasks"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "citations"
    ADD CONSTRAINT "citations_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "chat_conversations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
