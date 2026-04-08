-- CreateTable
CREATE TABLE "chat_citations" (
    "id" TEXT NOT NULL,
    "chatMessageId" TEXT NOT NULL,
    "citationIndex" INTEGER NOT NULL,
    "chunkId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "documentName" TEXT NOT NULL,
    "pageNumber" INTEGER,
    "snippet" TEXT,
    "regions" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_citations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_citations_chatMessageId_idx" ON "chat_citations"("chatMessageId");

-- CreateIndex
CREATE INDEX "chat_citations_documentId_idx" ON "chat_citations"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "chat_citations_chatMessageId_citationIndex_key" ON "chat_citations"("chatMessageId", "citationIndex");

-- AddForeignKey
ALTER TABLE "chat_citations" ADD CONSTRAINT "chat_citations_chatMessageId_fkey" FOREIGN KEY ("chatMessageId") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
