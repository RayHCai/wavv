-- AlterTable
ALTER TABLE "citations" ADD COLUMN     "sourceUrl" TEXT;

-- CreateIndex
CREATE INDEX "UrlRegistry_contentDocumentId_idx" ON "UrlRegistry"("contentDocumentId");
