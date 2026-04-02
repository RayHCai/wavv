import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ChatService } from '../services/chat.service';
import { WorkerService } from '../services/worker.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { SQSService } from '../services/sqs.service';
import { config } from '../config/env';

export class ChatController {
    /**
     * Create a new conversation (and optionally add a first message)
     * POST /api/v1/chats
     */
    static async createConversation(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { organizationId, userId } = req.authContext;
        const agentTaskId = req.isAgentAuth ? req.agentTask?.id : undefined;
        const createdById = req.isAgentAuth ? undefined : userId;

        const {
            title,
            message,
            response,
            linkedDocumentIds,
            externalSearchEnabled,
            taskId,
            projectId,
            workspaceId,
        } = req.body;

        if (!message) {
            return ResponseUtil.error(
                res,
                'Message is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (typeof externalSearchEnabled !== 'boolean') {
            return ResponseUtil.error(
                res,
                'externalSearchEnabled is required and must be a boolean',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const conversation = await ChatService.createConversation({
                title,
                createdById,
                agentTaskId,
                organizationId,
                linkedDocumentIds,
                taskId,
                projectId,
                workspaceId,
            });

            // Add the first message to the conversation
            const chatMessage = await ChatService.addMessage({
                conversationId: conversation.id,
                message,
                createdById,
                agentTaskId,
                response,
            });

            // TODO: Need to extrapolate this so that it doesn't repeat code

            // Publish chat message to SQS
            try {
                await SQSService.publishMessage({
                    messageType: 'chat-message',
                    data: {
                        conversationId: conversation.id,
                        messageId: chatMessage.id,
                        userId: createdById,
                        agentTaskId,
                        message: chatMessage.message,
                        organizationId,
                        externalSearchEnabled,
                        createdAt: chatMessage.createdAt,
                    },
                    queueUrl: config.aws.sqs.chatMessageQueueUrl,
                    messageGroupId: conversation.id,
                });

                logger.info('Published chat message to SQS', {
                    conversationId: conversation.id,
                    messageId: chatMessage.id,
                    organizationId,
                });
            }
            catch (sqsError) {
                // Log error but don't fail the conversation creation
                logger.error('Failed to publish chat message to SQS', {
                    error: sqsError,
                    conversationId: conversation.id,
                });
            }

            return ResponseUtil.success(
                res,
                { conversation, message: chatMessage },
                201,
            );
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create conversation', {
                error: errorMessage,
                createdById,
                agentTaskId,
            });
            return ResponseUtil.error(
                res,
                `Failed to create conversation: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a conversation by ID (owner or same-org agent can view)
     * GET /api/v1/chats/:id
     *
     * If the conversation has messages with citations, enriches the response
     * with chunk details from the Worker Service.
     */
    static async getConversationById(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { organizationId, userId } = req.authContext;

        try {
            const conversation = await ChatService.getConversationById(
                id,
                organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // User auth: verify the user owns this conversation
            if (!req.isAgentAuth && conversation.createdById !== userId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this conversation',
                    403,
                    'FORBIDDEN',
                );
            }

            // Collect all unique citation IDs across every message in the conversation
            const allCitationIds = new Set<string>();
            const messages = (conversation as any).messages ?? [];
            for (const msg of messages) {
                if (msg.response) {
                    for (const citationId of WorkerService.parseCitationIds(
                        msg.response,
                    )) {
                        allCitationIds.add(citationId);
                    }
                }
            }

            logger.info('Parsed citation IDs from conversation', {
                conversationId: id,
                numCitationIds: allCitationIds.size,
                citationIds: Array.from(allCitationIds),
                organizationId,
            });

            // Fetch all cited chunks individually from the worker service
            let sources = null;
            if (allCitationIds.size > 0 && organizationId) {
                try {
                    const chunksResponse = await WorkerService.getChunksByIds(
                        Array.from(allCitationIds),
                        organizationId,
                    );
                    sources = chunksResponse.chunks;
                    logger.info('Citation enrichment result', {
                        conversationId: id,
                        numFound: chunksResponse.chunks.length,
                        numNotFound: chunksResponse.not_found.length,
                        notFoundIds: chunksResponse.not_found,
                    });
                }
                catch (enrichError) {
                    logger.error(
                        'Failed to enrich conversation with chunk details',
                        {
                            error: enrichError,
                            conversationId: id,
                            citationIds: Array.from(allCitationIds),
                        },
                    );
                }
            }

            return ResponseUtil.success(res, {
                ...conversation,
                sources,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch conversation', {
                error: errorMessage,
                conversationId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch conversation: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all conversations for the authenticated user
     * GET /api/v1/chats
     */
    static async getUserConversations(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            const conversations = await ChatService.getConversationsByUser(
                req.authContext.userId,
            );

            return ResponseUtil.success(res, conversations);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch user conversations', {
                error: errorMessage,
                userId: req.authContext.userId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch user conversations: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a message's response (service authentication required)
     * PATCH /api/v1/chats/:id/response
     */
    static async updateMessageResponse(req: ServiceAuthRequest, res: Response) {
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
            const updatedMessage = await ChatService.updateMessageResponse(id, {
                response,
            });

            return ResponseUtil.success(res, updatedMessage);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update message response', {
                error: errorMessage,
                messageId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update message response: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Add a message to an existing conversation
     * POST /api/v1/chats/:id/messages
     */
    static async addMessageToConversation(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { id } = req.params;
        const { message, externalSearchEnabled } = req.body;

        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { organizationId, userId } = req.authContext;
        const agentTaskId = req.isAgentAuth ? req.agentTask?.id : undefined;
        const createdById = req.isAgentAuth ? undefined : userId;

        if (!message) {
            return ResponseUtil.error(
                res,
                'Message is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (typeof externalSearchEnabled !== 'boolean') {
            return ResponseUtil.error(
                res,
                'externalSearchEnabled is required and must be a boolean',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const conversation = await ChatService.getConversationById(
                id,
                organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // User auth: verify ownership
            if (!req.isAgentAuth && conversation.createdById !== userId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to add messages to this conversation',
                    403,
                    'FORBIDDEN',
                );
            }

            const chatMessage = await ChatService.addMessage({
                conversationId: id,
                message,
                createdById,
                agentTaskId,
            });

            // Publish chat message to SQS
            try {
                await SQSService.publishMessage({
                    messageType: 'chat-message',
                    data: {
                        conversationId: id,
                        messageId: chatMessage.id,
                        userId: createdById,
                        agentTaskId,
                        message: chatMessage.message,
                        organizationId,
                        externalSearchEnabled,
                        createdAt: chatMessage.createdAt,
                    },
                    queueUrl: config.aws.sqs.chatMessageQueueUrl,
                    messageGroupId: id,
                });
            }
            catch (sqsError) {
                logger.error('Failed to publish chat message to SQS', {
                    error: sqsError,
                    conversationId: id,
                    messageId: chatMessage.id,
                });
            }

            return ResponseUtil.success(res, chatMessage, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add message to conversation', {
                error: errorMessage,
                conversationId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to add message: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a message's feedback (thumbs up/down)
     * PATCH /api/v1/chats/messages/:messageId/feedback
     */
    static async updateMessageFeedback(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { messageId } = req.params;
        const { feedback } = req.body;

        if (
            feedback !== 'POSITIVE' &&
            feedback !== 'NEGATIVE' &&
            feedback !== null
        ) {
            return ResponseUtil.error(
                res,
                'Feedback must be "POSITIVE", "NEGATIVE", or null',
                400,
                'VALIDATION_ERROR',
            );
        }

        const { userId } = req.authContext;

        try {
            const message = await ChatService.getMessageById(messageId);
            if (!message) {
                return ResponseUtil.error(
                    res,
                    'Message not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify the user owns the conversation
            if (message.conversation.createdById !== userId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to provide feedback on this message',
                    403,
                    'FORBIDDEN',
                );
            }

            const updated = await ChatService.updateMessageFeedback(
                messageId,
                feedback,
            );

            return ResponseUtil.success(res, updated);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update message feedback', {
                error: errorMessage,
                messageId,
                userId,
            });
            return ResponseUtil.error(
                res,
                `Failed to update message feedback: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get conversation message history (service or agent authentication)
     * GET /api/v1/chats/:id/history
     */
    static async getConversationHistory(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        if (!req.isServiceAuth && !req.isAgentAuth) {
            return ResponseUtil.error(
                res,
                'Service or agent authentication required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

        try {
            // For agent auth, verify the conversation belongs to the agent's org
            if (req.isAgentAuth) {
                if (!req.authContext) {
                    return ResponseUtil.error(
                        res,
                        'Auth context required',
                        401,
                        'UNAUTHORIZED',
                    );
                }

                const conversation = await ChatService.getConversationById(
                    id,
                    req.authContext.organizationId,
                );
                if (!conversation) {
                    return ResponseUtil.error(
                        res,
                        'Conversation not found',
                        404,
                        'NOT_FOUND',
                    );
                }
            }

            const messages = await ChatService.getConversationMessages(id);
            return ResponseUtil.success(res, { messages });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch conversation history', {
                error: errorMessage,
                conversationId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch conversation history: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a conversation (only the owner can delete it)
     * DELETE /api/v1/chats/:id
     */
    static async deleteConversation(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { organizationId, userId } = req.authContext;

        try {
            const conversation = await ChatService.getConversationById(
                id,
                organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify the user owns this conversation
            if (conversation.createdById !== userId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to delete this conversation',
                    403,
                    'FORBIDDEN',
                );
            }

            await ChatService.deleteConversation(id);

            return ResponseUtil.success(res, {
                message: 'Conversation deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete conversation', {
                error: errorMessage,
                userId,
                conversationId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete conversation: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
