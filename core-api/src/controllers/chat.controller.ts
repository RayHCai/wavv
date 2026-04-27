import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { ChatService } from '@/services/chat.service';
import { AgentTaskService } from '@/services/agent-task.service';
import {
    AgentOrchestratorService,
    type OrchestratorTaskContext,
} from '@/services/agent-orchestrator.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import {
    requireUser,
    handleControllerError,
    requireConversationOwner,
} from '@/utils/controller-helpers';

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
/**
 * Normalize the frontend chat context (singular camelCase IDs) into the
 * shape the agent-service expects (plural camelCase arrays).
 *
 * Frontend sends:  { projectId: "p1", taskId: "t1", documentIds: ["d1"] }
 * Agent expects:   { projectIds: ["p1"], taskIds: ["t1"], documentIds: ["d1"] }
 */
function normalizeContext(
    raw: Record<string, unknown>,
): OrchestratorTaskContext {
    const ctx: OrchestratorTaskContext = {};

    // documentIds — already an array from the frontend
    const docIds = raw.documentIds;
    if (Array.isArray(docIds) && docIds.length > 0) {
        ctx.documentIds = docIds.filter(
            (id): id is string => typeof id === 'string',
        );
    }

    // projectId (singular string) → projectIds (array)
    const projectId = raw.projectId;
    if (typeof projectId === 'string' && projectId.length > 0) {
        ctx.projectIds = [projectId];
    }

    // taskId (singular string) → taskIds (array)
    const taskId = raw.taskId;
    if (typeof taskId === 'string' && taskId.length > 0) {
        ctx.taskIds = [taskId];
    }

    return ctx;
}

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
                ErrorCode.VALIDATION_ERROR,
            );
            return undefined;
        }
        const parent = await AgentTaskService.getAgentTaskById(value);
        if (!parent || parent.organizationId !== organizationId) {
            ResponseUtil.error(
                res,
                'Previous agent task not found',
                404,
                ErrorCode.NOT_FOUND,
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
                context: normalizeContext(args.context),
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
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(res, error, 'create conversation');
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
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const conversation = await ChatService.getConversationById(
                id,
                user.organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }
            if (!requireConversationOwner(conversation, user.id, res)) return;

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
            return handleControllerError(
                res,
                error,
                'add message to conversation',
                { conversationId: id },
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
            const user = await requireUser(req, res);
            if (!user) return;

            const conversations = await ChatService.listConversationsByUser(
                user.id,
            );
            return ResponseUtil.success(res, conversations);
        }
        catch (error) {
            return handleControllerError(res, error, 'list conversations');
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
            const user = await requireUser(req, res);
            if (!user) return;

            const conversation = await ChatService.getConversationById(
                id,
                user.organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }
            if (!requireConversationOwner(conversation, user.id, res)) return;

            return ResponseUtil.success(res, conversation);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch conversation', {
                conversationId: id,
            });
        }
    }

    /**
     * DELETE /api/v1/chats/:id
     */
    static async deleteConversation(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const conversation = await ChatService.getConversationById(
                id,
                user.organizationId,
            );
            if (!conversation) {
                return ResponseUtil.error(
                    res,
                    'Conversation not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }
            if (!requireConversationOwner(conversation, user.id, res)) return;

            await ChatService.deleteConversation(id);
            return ResponseUtil.success(res, {
                message: 'Conversation deleted',
            });
        }
        catch (error) {
            return handleControllerError(res, error, 'delete conversation', {
                conversationId: id,
            });
        }
    }
}
