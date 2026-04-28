import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { s3Service } from '@/services/s3.service';
import { logger } from '@/utils/logger';

/**
 * Eager-load shape used by conversation read endpoints. Each conversation
 * includes its agent tasks (oldest first) with response + citations
 * populated — one round-trip renders the full thread.
 */
const CONVERSATION_INCLUDE = {
    agentTasks: {
        orderBy: { createdAt: 'asc' as const },
        include: {
            response: true,
            citations: {
                orderBy: { createdAt: 'asc' as const },
            },
            outputDocument: {
                select: {
                    id: true,
                    filename: true,
                    originalName: true,
                    filesize: true,
                    mimeType: true,
                    status: true,
                    source: true,
                    createdAt: true,
                },
            },
        },
    },
} as const;

/**
 * Citation payload accepted from the agent callback. Stable fields are
 * persisted as columns; anything extra (bbox, section headers, etc.)
 * lands in `metadata`.
 */
export interface CitationPayload {
    chunkId: string;
    documentId?: string | null;
    documentName?: string | null;
    pageNumber?: number | null;
    snippet?: string | null;
    score?: number | null;
    sourceUrl?: string | null;
    metadata?: Record<string, unknown> | null;
}

export class ChatService {
    /**
     * Create a new empty conversation owned by the given user.
     */
    static async createConversation(params: {
        createdById: string;
        organizationId: string;
        title?: string | null;
    }) {
        const conversation = await prisma.chatConversation.create({
            data: {
                title: params.title ?? null,
                createdById: params.createdById,
                organizationId: params.organizationId,
            },
            include: CONVERSATION_INCLUDE,
        });

        logger.info('Created chat conversation', {
            conversationId: conversation.id,
            createdById: params.createdById,
        });

        return conversation;
    }

    /**
     * Bump the parent conversation's updatedAt. Called after each new
     * agent task is attached so list-by-recency stays correct.
     */
    static async touchConversation(conversationId: string) {
        await prisma.chatConversation.update({
            where: { id: conversationId },
            data: { updatedAt: new Date() },
        });
    }

    /**
     * Persist citations for a completed agent task. Called from the
     * agent-task submitResponse callback. The conversationId is derived
     * from the agent task itself so callers don't have to pass it.
     *
     * No-op for agent tasks that aren't part of a conversation (e.g. MCP,
     * internal scripts) — citations only make sense in chat context.
     */
    static async persistCitations(
        agentTaskId: string,
        citations: CitationPayload[],
    ) {
        if (citations.length === 0) return { count: 0 };

        const task = await prisma.agentTask.findUnique({
            where: { id: agentTaskId },
            select: { conversationId: true },
        });
        if (!task?.conversationId) {
            logger.debug('Skipping citation persistence — non-chat task', {
                agentTaskId,
            });
            return { count: 0 };
        }

        // Batch-lookup source URLs for crawler-sourced documents so
        // citations carry a clickable link back to the original page.
        const docIds = [
            ...new Set(
                citations
                    .map((c) => c.documentId)
                    .filter((id): id is string => !!id),
            ),
        ];

        const urlEntries =
            docIds.length > 0
                ? await prisma.urlRegistry.findMany({
                    where: { contentDocumentId: { in: docIds } },
                    select: { contentDocumentId: true, url: true },
                })
                : [];

        const docIdToUrl = new Map(
            urlEntries.map((e) => [e.contentDocumentId!, e.url]),
        );

        const result = await prisma.citation.createMany({
            data: citations.map((c) => {
                // Resolve sourceUrl: explicit > UrlRegistry lookup > chunkId URL fallback
                const resolvedSourceUrl =
                    c.sourceUrl ??
                    (c.documentId
                        ? (docIdToUrl.get(c.documentId) ?? null)
                        : null) ??
                    (/^https?:\/\//i.test(c.chunkId) ? c.chunkId : null);

                return {
                    agentTaskId,
                    conversationId: task.conversationId!,
                    chunkId: c.chunkId,
                    documentId: c.documentId ?? null,
                    documentName: c.documentName ?? null,
                    pageNumber: c.pageNumber ?? null,
                    snippet: c.snippet ?? null,
                    score: c.score ?? null,
                    sourceUrl: resolvedSourceUrl,
                    metadata:
                        c.metadata === null || c.metadata === undefined
                            ? Prisma.JsonNull
                            : (c.metadata as Prisma.InputJsonValue),
                };
            }),
        });

        logger.info('Persisted citations', {
            agentTaskId,
            conversationId: task.conversationId,
            count: result.count,
        });

        return result;
    }

    static async getConversationById(id: string, organizationId: string) {
        return prisma.chatConversation.findFirst({
            where: { id, organizationId },
            include: CONVERSATION_INCLUDE,
        });
    }

    static async listConversationsByUser(userId: string) {
        return prisma.chatConversation.findMany({
            where: { createdById: userId },
            include: CONVERSATION_INCLUDE,
            orderBy: { updatedAt: 'desc' },
        });
    }

    static async deleteConversation(id: string) {
        // Clean up agent output documents (S3 files + DB) before cascade
        const documents = await prisma.document.findMany({
            where: { agentTask: { conversationId: id } },
            select: { id: true, s3Key: true, ocrS3Key: true },
        });

        if (documents.length > 0) {
            const s3Deletions: Promise<void>[] = [];
            for (const doc of documents) {
                if (doc.s3Key) {
                    s3Deletions.push(
                        s3Service.deleteFile(doc.s3Key).catch((error) => {
                            logger.error(
                                'Failed to delete S3 file during chat deletion',
                                {
                                    error,
                                    s3Key: doc.s3Key,
                                    documentId: doc.id,
                                    conversationId: id,
                                },
                            );
                        }),
                    );
                }
                if (doc.ocrS3Key) {
                    s3Deletions.push(
                        s3Service.deleteFile(doc.ocrS3Key).catch((error) => {
                            logger.error(
                                'Failed to delete OCR S3 file during chat deletion',
                                {
                                    error,
                                    ocrS3Key: doc.ocrS3Key,
                                    documentId: doc.id,
                                    conversationId: id,
                                },
                            );
                        }),
                    );
                }
            }
            await Promise.all(s3Deletions);

            await prisma.document.updateMany({
                where: { id: { in: documents.map((d) => d.id) } },
                data: { status: 'DELETED', deletedAt: new Date() },
            });

            logger.info('Cleaned up agent output documents', {
                conversationId: id,
                documentCount: documents.length,
            });
        }

        await prisma.chatConversation.delete({ where: { id } });
        logger.info('Deleted chat conversation', { conversationId: id });
    }
}
