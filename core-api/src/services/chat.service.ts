import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { ChatStatus } from '@prisma/client';

export interface CreateChatParams {
    message: string;
    sentBy: string;
    response?: string;
    linkedDocumentIds?: string[];
}

export interface UpdateChatStatusParams {
    status: ChatStatus;
}

export interface UpdateChatResponseParams {
    response: string;
}

export class ChatService {
    /**
     * Create a new chat (default status is SENT)
     */
    static async createChat(params: CreateChatParams) {
        try {
            const chat = await prisma.chat.create({
                data: {
                    message: params.message,
                    response: params.response,
                    status: ChatStatus.SENT, // Default to SENT as per requirement
                    sentByUser: {
                        connect: { id: params.sentBy },
                    },
                    ...(params.linkedDocumentIds &&
                        params.linkedDocumentIds.length > 0 && {
                        linkedDocuments: {
                            connect: params.linkedDocumentIds.map((id) => ({
                                id,
                            })),
                        },
                    }),
                },
                include: {
                    sentByUser: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedDocuments: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                            sharepointSiteId: true,
                        },
                    },
                },
            });

            logger.info('Created new chat', {
                chatId: chat.id,
                sentBy: params.sentBy,
                status: chat.status,
            });

            return chat;
        }
        catch (error) {
            logger.error('Error creating chat', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Get a chat by ID
     */
    static async getChatById(chatId: string) {
        try {
            const chat = await prisma.chat.findUnique({
                where: { id: chatId },
                include: {
                    sentByUser: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedDocuments: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                            sharepointSiteId: true,
                        },
                    },
                },
            });

            return chat;
        }
        catch (error) {
            logger.error('Error fetching chat', { error, chatId });
            throw error;
        }
    }

    /**
     * Get all chats for a specific user
     */
    static async getChatsByUser(userId: string) {
        try {
            const chats = await prisma.chat.findMany({
                where: {
                    sentBy: userId,
                },
                include: {
                    sentByUser: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedDocuments: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                            sharepointSiteId: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return chats;
        }
        catch (error) {
            logger.error('Error fetching user chats', { error, userId });
            throw error;
        }
    }

    /**
     * Update a chat's status
     */
    static async updateChatStatus(
        chatId: string,
        params: UpdateChatStatusParams,
    ) {
        try {
            const chat = await prisma.chat.update({
                where: { id: chatId },
                data: {
                    status: params.status,
                },
                include: {
                    sentByUser: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedDocuments: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                            sharepointSiteId: true,
                        },
                    },
                },
            });

            logger.info('Updated chat status', {
                chatId,
                status: params.status,
            });

            return chat;
        }
        catch (error) {
            logger.error('Error updating chat status', {
                error,
                chatId,
                params,
            });
            throw error;
        }
    }

    /**
     * Update a chat's response
     */
    static async updateChatResponse(
        chatId: string,
        params: UpdateChatResponseParams,
    ) {
        try {
            const chat = await prisma.chat.update({
                where: { id: chatId },
                data: {
                    response: params.response,
                },
                include: {
                    sentByUser: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedDocuments: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                            sharepointSiteId: true,
                        },
                    },
                },
            });

            logger.info('Updated chat response', {
                chatId,
            });

            return chat;
        }
        catch (error) {
            logger.error('Error updating chat response', {
                error,
                chatId,
                params,
            });
            throw error;
        }
    }

    /**
     * Delete a chat
     */
    static async deleteChat(chatId: string) {
        try {
            await prisma.chat.delete({
                where: { id: chatId },
            });

            logger.info('Deleted chat', { chatId });
        }
        catch (error) {
            logger.error('Error deleting chat', { error, chatId });
            throw error;
        }
    }
}
