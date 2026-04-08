import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateConversationParams {
    title?: string;
    createdById?: string;
    agentTaskId?: string;
    organizationId: string;
    taskId?: string;
    projectId?: string;
    workspaceId?: string;
    linkedDocumentIds?: string[];
}

export interface AddMessageParams {
    conversationId: string;
    message: string;
    createdById?: string;
    agentTaskId?: string;
    response?: string;
}

export interface CitationInput {
    citationIndex: number;
    chunkId: string;
    documentId: string;
    documentName: string;
    pageNumber?: number | null;
    snippet?: string | null;
    regions?: Record<string, unknown>[] | null;
}

export interface UpdateMessageResponseParams {
    response: string;
    citations?: CitationInput[];
}

const CONVERSATION_INCLUDE = {
    createdBy: {
        select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
        },
    },
    messages: {
        include: {
            createdBy: {
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                },
            },
            citations: {
                orderBy: { citationIndex: 'asc' as const },
            },
        },
        orderBy: { createdAt: 'asc' as const },
    },
    linkedDocuments: {
        select: {
            id: true,
            filename: true,
            originalName: true,
            filesize: true,
            mimeType: true,
            sharepointSiteId: true,
        },
    },
};

export class ChatService {
    /**
     * Create a new conversation
     */
    static async createConversation(params: CreateConversationParams) {
        try {
            const conversation = await prisma.chatConversation.create({
                data: {
                    title: params.title,
                    createdById: params.createdById,
                    agentTaskId: params.agentTaskId,
                    organizationId: params.organizationId,
                    taskId: params.taskId,
                    projectId: params.projectId,
                    workspaceId: params.workspaceId,
                    ...(params.linkedDocumentIds &&
                        params.linkedDocumentIds.length > 0 && {
                        linkedDocuments: {
                            connect: params.linkedDocumentIds.map((id) => ({
                                id,
                            })),
                        },
                    }),
                },
                include: CONVERSATION_INCLUDE,
            });

            logger.info('Created new conversation', {
                conversationId: conversation.id,
                createdById: params.createdById,
                agentTaskId: params.agentTaskId,
                organizationId: params.organizationId,
            });

            return conversation;
        }
        catch (error) {
            logger.error('Error creating conversation', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Add a message to a conversation
     */
    static async addMessage(params: AddMessageParams) {
        try {
            const message = await prisma.chatMessage.create({
                data: {
                    message: params.message,
                    response: params.response,
                    createdById: params.createdById,
                    agentTaskId: params.agentTaskId,
                    conversationId: params.conversationId,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            logger.info('Added message to conversation', {
                messageId: message.id,
                conversationId: params.conversationId,
                createdById: params.createdById,
            });

            return message;
        }
        catch (error) {
            logger.error('Error adding message', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Get a conversation by ID (with messages), optionally scoped to an organization.
     * When organizationId is provided, only returns the conversation if it belongs
     * to that organization — preventing cross-org data access.
     */
    static async getConversationById(
        conversationId: string,
        organizationId?: string,
    ) {
        try {
            const conversation = await prisma.chatConversation.findFirst({
                where: {
                    id: conversationId,
                    ...(organizationId && { organizationId }),
                },
                include: CONVERSATION_INCLUDE,
            });

            return conversation;
        }
        catch (error) {
            logger.error('Error fetching conversation', {
                error,
                conversationId,
            });
            throw error;
        }
    }

    /**
     * Get all conversations for a specific user
     */
    static async getConversationsByUser(userId: string) {
        try {
            const conversations = await prisma.chatConversation.findMany({
                where: {
                    createdById: userId,
                },
                include: CONVERSATION_INCLUDE,
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return conversations;
        }
        catch (error) {
            logger.error('Error fetching user conversations', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Update a message's response and optionally persist citations in the same transaction.
     */
    static async updateMessageResponse(
        messageId: string,
        params: UpdateMessageResponseParams,
    ) {
        try {
            const citations = params.citations;

            if (citations && citations.length > 0) {
                // Use a transaction to persist response + citations atomically
                const [message] = await prisma.$transaction([
                    prisma.chatMessage.update({
                        where: { id: messageId },
                        data: { response: params.response },
                        include: {
                            createdBy: {
                                select: {
                                    id: true,
                                    email: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                            citations: true,
                        },
                    }),
                    prisma.chatCitation.createMany({
                        data: citations.map((c) => ({
                            chatMessageId: messageId,
                            citationIndex: c.citationIndex,
                            chunkId: c.chunkId,
                            documentId: c.documentId,
                            documentName: c.documentName,
                            pageNumber: c.pageNumber ?? null,
                            snippet: c.snippet ?? null,
                            regions:
                                (c.regions as Prisma.InputJsonValue) ??
                                Prisma.JsonNull,
                        })),
                    }),
                ]);

                logger.info('Updated message response with citations', {
                    messageId,
                    numCitations: citations.length,
                });

                return message;
            }

            const message = await prisma.chatMessage.update({
                where: { id: messageId },
                data: { response: params.response },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            logger.info('Updated message response', { messageId });

            return message;
        }
        catch (error) {
            logger.error('Error updating message response', {
                error,
                messageId,
            });
            throw error;
        }
    }

    /**
     * Get ordered messages for a conversation (for service-to-service history fetch)
     */
    static async getConversationMessages(conversationId: string) {
        try {
            return await prisma.chatMessage.findMany({
                where: { conversationId },
                orderBy: { createdAt: 'asc' },
                select: {
                    id: true,
                    message: true,
                    response: true,
                    createdAt: true,
                },
            });
        }
        catch (error) {
            logger.error('Error fetching conversation messages', {
                error,
                conversationId,
            });
            throw error;
        }
    }

    /**
     * Update a message's feedback (POSITIVE, NEGATIVE, or null to clear)
     */
    static async updateMessageFeedback(
        messageId: string,
        feedback: 'POSITIVE' | 'NEGATIVE' | null,
    ) {
        try {
            const message = await prisma.chatMessage.update({
                where: { id: messageId },
                data: { feedback },
            });

            logger.info('Updated message feedback', {
                messageId,
                feedback,
            });

            return message;
        }
        catch (error) {
            logger.error('Error updating message feedback', {
                error,
                messageId,
            });
            throw error;
        }
    }

    /**
     * Get a single message by ID
     */
    static async getMessageById(messageId: string) {
        return prisma.chatMessage.findUnique({
            where: { id: messageId },
            include: {
                conversation: {
                    select: { createdById: true, organizationId: true },
                },
            },
        });
    }

    /**
     * Delete a conversation and all its messages
     */
    static async deleteConversation(conversationId: string) {
        try {
            await prisma.chatConversation.delete({
                where: { id: conversationId },
            });

            logger.info('Deleted conversation', { conversationId });
        }
        catch (error) {
            logger.error('Error deleting conversation', {
                error,
                conversationId,
            });
            throw error;
        }
    }
}
