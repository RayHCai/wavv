import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ChatService } from '../services/chat.service';
import { UserService } from '../services/user.service';
import { WorkerService } from '../services/worker.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { ChatStatus } from '@prisma/client';
import { SQSService } from '../services/sqs.service';
import { config } from '../config/env';

export class ChatController {
    /**
     * Create a new chat (status defaults to SENT)
     * POST /api/v1/chats
     */
    static async createChat(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { message, response, linkedDocumentIds } = req.body;

        if (!message) {
            return ResponseUtil.error(
                res,
                'Message is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const chat = await ChatService.createChat({
                message,
                response,
                sentBy: user.id,
                linkedDocumentIds,
            });

            // Publish chat message to SQS
            try {
                // Get user's selected SharePoint sites to extract site IDs
                const selectedSites = await UserService.getSelectedSites(
                    user.organizationId!,
                );
                const uniqueSharepointSiteIds = selectedSites.map(
                    (site) => site.id,
                );

                await SQSService.publishMessage({
                    messageType: 'chat-message',
                    data: {
                        chatId: chat.id,
                        userId: chat.sentBy,
                        message: chat.message,
                        sharepointSiteIds: uniqueSharepointSiteIds,
                        createdAt: chat.createdAt,
                    },
                    queueUrl: config.aws.sqs.chatMessageQueueUrl,
                });

                logger.info('Published chat message to SQS', {
                    chatId: chat.id,
                    sharepointSiteIds: uniqueSharepointSiteIds,
                });
            }
            catch (sqsError) {
                // Log error but don't fail the chat creation
                logger.error('Failed to publish chat message to SQS', {
                    error: sqsError,
                    chatId: chat.id,
                });
            }

            return ResponseUtil.success(res, chat, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create chat', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to create chat: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a chat by ID (only the owner can view it)
     * GET /api/v1/chats/:id
     *
     * If the chat has a response with citations, enriches the response
     * with chunk details from the Worker Service.
     */
    static async getChatById(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const chat = await ChatService.getChatById(id);
            if (!chat) {
                return ResponseUtil.error(
                    res,
                    'Chat not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify the user owns this chat
            if (chat.sentBy !== user.id) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this chat',
                    403,
                    'FORBIDDEN',
                );
            }

            // Enrich with chunk details if response contains citations
            let sources = null;
            if (chat.response) {
                const citationIds = WorkerService.parseCitationIds(
                    chat.response,
                );

                if (citationIds.length > 0) {
                    try {
                        // Get user's selected SharePoint sites
                        const selectedSites =
                            await UserService.getSelectedSites(
                                user.organizationId!,
                            );
                        const siteIds = selectedSites.map((site) => site.id);

                        if (siteIds.length > 0) {
                            const chunksResponse =
                                await WorkerService.getChunksByIds(
                                    citationIds,
                                    siteIds,
                                );
                            sources = chunksResponse.chunks;
                        }
                    }
                    catch (enrichError) {
                        // Log error but don't fail the request
                        logger.warn(
                            'Failed to enrich chat with chunk details',
                            {
                                error: enrichError,
                                chatId: id,
                            },
                        );
                    }
                }
            }

            return ResponseUtil.success(res, {
                ...chat,
                sources,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch chat', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                chatId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch chat: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all chats for the authenticated user
     * GET /api/v1/chats
     */
    static async getUserChats(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const chats = await ChatService.getChatsByUser(user.id);

            return ResponseUtil.success(res, chats);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch user chats', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch user chats: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a chat's status (service authentication required)
     * PATCH /api/v1/chats/:id/status
     */
    static async updateChatStatus(req: ServiceAuthRequest, res: Response) {
        if (!req.isServiceAuth) {
            return ResponseUtil.error(
                res,
                'Service authentication required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { status } = req.body;

        if (!status) {
            return ResponseUtil.error(
                res,
                'Status is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        // Validate status is a valid ChatStatus enum value
        if (!Object.values(ChatStatus).includes(status as ChatStatus)) {
            return ResponseUtil.error(
                res,
                'Invalid status value. Must be one of: DRAFT, SENT, FAILED, SUCCESS',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const chat = await ChatService.getChatById(id);
            if (!chat) {
                return ResponseUtil.error(
                    res,
                    'Chat not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const updatedChat = await ChatService.updateChatStatus(id, {
                status: status as ChatStatus,
            });

            return ResponseUtil.success(res, updatedChat);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update chat status', {
                error: errorMessage,
                chatId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update chat status: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a chat's response (service authentication required)
     * PATCH /api/v1/chats/:id/response
     */
    static async updateChatResponse(req: ServiceAuthRequest, res: Response) {
        if (!req.isServiceAuth) {
            return ResponseUtil.error(
                res,
                'Service authentication required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { response } = req.body;

        if (response === undefined || response === null) {
            return ResponseUtil.error(
                res,
                'Response is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (typeof response !== 'string') {
            return ResponseUtil.error(
                res,
                'Response must be a string',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const chat = await ChatService.getChatById(id);
            if (!chat) {
                return ResponseUtil.error(
                    res,
                    'Chat not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const updatedChat = await ChatService.updateChatResponse(id, {
                response,
            });

            return ResponseUtil.success(res, updatedChat);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update chat response', {
                error: errorMessage,
                chatId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update chat response: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a chat (only the owner can delete it)
     * DELETE /api/v1/chats/:id
     */
    static async deleteChat(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const chat = await ChatService.getChatById(id);
            if (!chat) {
                return ResponseUtil.error(
                    res,
                    'Chat not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify the user owns this chat
            if (chat.sentBy !== user.id) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to delete this chat',
                    403,
                    'FORBIDDEN',
                );
            }

            await ChatService.deleteChat(id);

            return ResponseUtil.success(res, {
                message: 'Chat deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete chat', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                chatId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete chat: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
