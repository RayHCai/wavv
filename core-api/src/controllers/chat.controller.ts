import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { ChatService } from '@/services/chat.service';
import { AgentTaskService } from '@/services/agent-task.service';
import { AgentOrchestratorService } from '@/services/agent-orchestrator.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';

/**
 * Chat persistence.
 *
 * A `ChatConversation` is the parent thread. Each turn in the thread IS an
 * `AgentTask` — the user's prompt lives on `AgentTask.prompt`, the
 * assistant response on `AgentTaskResponse.output`, and citations are
 * their own table (`Citation`) keyed by agentTaskId + conversationId.
 *
 * There is no separate `ChatMessage` model — AgentTask plays that role.
 *
 * Lifecycle of a single user prompt:
 *   1. Frontend POSTs to /chats (new convo) or /chats/:id/messages (existing).
 *   2. Controller creates an `AgentTask` with `conversationId` set, then
 *      dispatches it to the orchestrator.
 *   3. Frontend subscribes to /agent-tasks/:id/stream for live updates.
 *   4. Agent callback POSTs to /agent-tasks/:id/response with
 *      `{ output, citations? }`. We persist the AgentTaskResponse and
 *      create Citation rows tied to the task + conversation.
 */
export class ChatController {
    /**
     * Validate that an optional `previousTaskId` on a request body is a
     * string referencing an AgentTask in the caller's organization. When
     * valid, returns the normalized id; when absent, returns null. When
     * invalid, sends the error response and returns `undefined` so the
     * caller can bail out.
     */
    private static async validatePreviousTaskId(
        value: unknown,
        organizationId: string,
        res: Response,
    ): Promise<string | null | undefined> {
        if (value === undefined || value === null) {
            return null;
        }
        if (typeof value !== 'string' || value.trim().length === 0) {
            ResponseUtil.error(
                res,
                'previousTaskId must be a non-empty string',
                400,
                'VALIDATION_ERROR',
            );
            return undefined;
        }
        const parent = await AgentTaskService.getAgentTaskById(value);
        if (!parent || parent.organizationId !== organizationId) {
            ResponseUtil.error(
                res,
                'Previous agent task not found',
                404,
                'NOT_FOUND',
            );
            return undefined;
        }
        return value;
    }

    /**
     * Shared helper: create an AgentTask inside a conversation and
     * dispatch it to the orchestrator. On orchestrator failure the task
     * is marked FAILED so the frontend can render an error state.
     */
    private static async createAndDispatchTurn(args: {
        prompt: string;
        context: Record<string, unknown>;
        createdById: string;
        organizationId: string;
        conversationId: string;
        previousTaskId?: string | null;
    }) {
        const agentTask = await AgentTaskService.createAgentTask({
            prompt: args.prompt,
            context: args.context,
            createdById: args.createdById,
            organizationId: args.organizationId,
            conversationId: args.conversationId,
            previousTaskId: args.previousTaskId ?? null,
        });

        try {
            await AgentOrchestratorService.createTask({
                agentTaskId: agentTask.id,
                authToken: agentTask.scopedToken,
                task: args.prompt,
                context: args.context,
            });
        }
        catch (orchestratorError) {
            logger.error('Failed to dispatch chat turn to orchestrator', {
                error:
                    orchestratorError instanceof Error
                        ? orchestratorError.message
                        : orchestratorError,
                agentTaskId: agentTask.id,
                conversationId: args.conversationId,
            });
            await AgentTaskService.updateAgentTaskStatus(
                agentTask.id,
                'FAILED',
            );
            throw orchestratorError;
        }

        // Bump the parent conversation's updatedAt so list-by-recency
        // reflects the new turn.
        await ChatService.touchConversation(args.conversationId);

        return agentTask;
    }

    /**
     * POST /api/v1/chats
     *
     * Create a new conversation, create the first agent task (with the
     * user's first prompt) tied to it, and dispatch. Returns
     * `{ conversation, agentTask }`.
     */
    static async createConversation(req: ServiceAuthRequest, res: Response) {
        const { message, title, context, previousTaskId } = req.body ?? {};

        if (typeof message !== 'string' || message.trim().length === 0) {
            return ResponseUtil.error(
                res,
                'message is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const normalizedPreviousTaskId =
                await ChatController.validatePreviousTaskId(
                    previousTaskId,
                    user.organizationId,
                    res,
                );
            if (normalizedPreviousTaskId === undefined) {
                return;
            }

            const conversation = await ChatService.createConversation({
                createdById: user.id,
                organizationId: user.organizationId,
                title: title ?? null,
            });

            const agentTask = await ChatController.createAndDispatchTurn({
                prompt: message,
                context: context ?? {},
                createdById: user.id,
                organizationId: user.organizationId,
                conversationId: conversation.id,
                previousTaskId: normalizedPreviousTaskId,
            });

            return ResponseUtil.success(res, { conversation, agentTask }, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create chat conversation', {
                error: errorMessage,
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
     * POST /api/v1/chats/:id/messages
     *
     * Append a new turn to an existing conversation and dispatch its
     * agent task. Returns `{ agentTask }`.
     */
    static async addMessageToConversation(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { id } = req.params;
        const { message, context, previousTaskId } = req.body ?? {};

        if (typeof message !== 'string' || message.trim().length === 0) {
            return ResponseUtil.error(
                res,
                'message is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const conversation = await ChatService.getConversationById(
                id,
                user.organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    'NOT_FOUND',
                );
            }
            if (conversation.createdById !== user.id) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to add messages to this conversation',
                    403,
                    'FORBIDDEN',
                );
            }

            const normalizedPreviousTaskId =
                await ChatController.validatePreviousTaskId(
                    previousTaskId,
                    user.organizationId,
                    res,
                );
            if (normalizedPreviousTaskId === undefined) {
                return;
            }

            const agentTask = await ChatController.createAndDispatchTurn({
                prompt: message,
                context: context ?? {},
                createdById: user.id,
                organizationId: user.organizationId,
                conversationId: id,
                previousTaskId: normalizedPreviousTaskId,
            });

            return ResponseUtil.success(res, { agentTask }, 201);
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
     * GET /api/v1/chats
     *
     * List the authenticated user's conversations with their agent tasks
     * (including responses + citations), newest activity first.
     */
    static async listConversations(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const conversations = await ChatService.listConversationsByUser(
                user.id,
            );
            return ResponseUtil.success(res, conversations);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to list conversations: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * GET /api/v1/chats/:id
     *
     * Returns the full conversation with all agent tasks (prompt,
     * response, citations).
     */
    static async getConversation(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const conversation = await ChatService.getConversationById(
                id,
                user.organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    'NOT_FOUND',
                );
            }
            if (conversation.createdById !== user.id) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this conversation',
                    403,
                    'FORBIDDEN',
                );
            }

            return ResponseUtil.success(res, conversation);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to fetch conversation: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * DELETE /api/v1/chats/:id
     */
    static async deleteConversation(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const conversation = await ChatService.getConversationById(
                id,
                user.organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    'NOT_FOUND',
                );
            }
            if (conversation.createdById !== user.id) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to delete this conversation',
                    403,
                    'FORBIDDEN',
                );
            }

            await ChatService.deleteConversation(id);
            return ResponseUtil.success(res, {
                message: 'Conversation deleted',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            return ResponseUtil.error(
                res,
                `Failed to delete conversation: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
