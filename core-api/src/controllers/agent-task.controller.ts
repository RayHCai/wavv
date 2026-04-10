import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { AgentTaskService } from '@/services/agent-task.service';
import { AgentOrchestratorService } from '@/services/agent-orchestrator.service';
import { ChatService } from '@/services/chat.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { sseManager } from '@/lib/sse-manager';

export class AgentTaskController {
    /**
     * Dispatch an agent task to the orchestrator service.
     * Shared by both user-auth and service-auth creation flows.
     */
    private static async dispatchToOrchestrator(
        agentTask: { id: string; scopedToken: string },
        prompt: string,
        context: Record<string, any>,
        res: Response,
    ): Promise<Response | null> {
        try {
            await AgentOrchestratorService.createTask({
                agentTaskId: agentTask.id,
                authToken: agentTask.scopedToken,
                task: prompt,
                context,
            });
            return null; // success
        }
        catch (orchestratorError) {
            logger.error('Failed to send task to agent orchestrator', {
                error:
                    orchestratorError instanceof Error
                        ? orchestratorError.message
                        : orchestratorError,
                agentTaskId: agentTask.id,
            });

            await AgentTaskService.updateAgentTaskStatus(
                agentTask.id,
                'FAILED',
            );

            return ResponseUtil.error(
                res,
                'Failed to send task to agent orchestrator',
                502,
                'ORCHESTRATOR_ERROR',
            );
        }
    }

    /**
     * Create a new agent task
     * POST /api/v1/agent-tasks
     * Auth: requireAuth('user', 'service')
     *
     * User auth: derives createdById/organizationId from Clerk JWT.
     * Service auth: requires createdById/organizationId in request body.
     */
    static async createAgentTask(req: ServiceAuthRequest, res: Response) {
        const { prompt, context } = req.body;

        if (!prompt || typeof prompt !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: prompt',
                400,
                'VALIDATION_ERROR',
            );
        }

        let createdById: string;
        let organizationId: string;

        if (req.isServiceAuth) {
            // Service auth: caller must provide identity fields
            const { createdById: bodyCreatedById, organizationId: bodyOrgId } =
                req.body;

            if (!bodyCreatedById || typeof bodyCreatedById !== 'string') {
                return ResponseUtil.error(
                    res,
                    'Missing required field: createdById',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!bodyOrgId || typeof bodyOrgId !== 'string') {
                return ResponseUtil.error(
                    res,
                    'Missing required field: organizationId',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            createdById = bodyCreatedById;
            organizationId = bodyOrgId;
        }
        else {
            // User auth: derive from Clerk JWT
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            createdById = user.id;
            organizationId = user.organizationId;
        }

        const agentTask = await AgentTaskService.createAgentTask({
            prompt,
            context: context ?? {},
            createdById,
            organizationId,
        });

        const errorResponse = await AgentTaskController.dispatchToOrchestrator(
            agentTask,
            prompt,
            context ?? {},
            res,
        );
        if (errorResponse) return errorResponse;

        return ResponseUtil.success(res, agentTask, 201);
    }

    /**
     * Get all agent tasks for the authenticated user's organization
     * GET /api/v1/agent-tasks
     * Auth: requireUserAuth
     */
    static async getAgentTasks(req: ServiceAuthRequest, res: Response) {
        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        const agentTasks = await AgentTaskService.getAgentTasksByOrganization(
            user.organizationId,
        );

        return ResponseUtil.success(res, agentTasks);
    }

    /**
     * Get an agent task by ID
     * GET /api/v1/agent-tasks/:id
     * Auth: requireAuth('user', 'service')
     *
     * Service auth: full access (worker polling for result).
     * User auth: restricted to same organization.
     */
    static async getAgentTaskById(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        const agentTask = await AgentTaskService.getAgentTaskById(id);
        if (!agentTask) {
            return ResponseUtil.error(
                res,
                'Agent task not found',
                404,
                'NOT_FOUND',
            );
        }

        // User auth: verify same organization
        if (!req.isServiceAuth) {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (agentTask.organizationId !== user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this agent task',
                    403,
                    'FORBIDDEN',
                );
            }
        }

        return ResponseUtil.success(res, agentTask);
    }

    /**
     * Callback: agent-orchestrator submits a response
     * POST /api/v1/agent-tasks/:id/response
     * Auth: requireAgentTokenAuth
     *
     * Body: { output: string, reasoning_steps?: object, citations?: Citation[] }
     *
     * If the agent task belongs to a chat conversation and citations are
     * provided, we persist them as Citation rows tied to the task +
     * conversation. Non-chat agent tasks (MCP, internal scripts) silently
     * skip citation persistence — citations only make sense in a
     * conversation context.
     */
    static async submitResponse(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { reasoning_steps, output, citations } = req.body;

        // Verify the agent can only operate on its own task
        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only submit responses for its own task',
                403,
                'FORBIDDEN',
            );
        }

        if (!output || typeof output !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: output',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (citations !== undefined && !Array.isArray(citations)) {
            return ResponseUtil.error(
                res,
                'citations must be an array when provided',
                400,
                'VALIDATION_ERROR',
            );
        }

        const agentTask = await AgentTaskService.getAgentTaskById(id);
        if (!agentTask) {
            return ResponseUtil.error(
                res,
                'Agent task not found',
                404,
                'NOT_FOUND',
            );
        }

        if (agentTask.response) {
            return ResponseUtil.error(
                res,
                'Agent task already has a response',
                409,
                'CONFLICT',
            );
        }

        const result = await AgentTaskService.createAgentTaskResponse({
            agentTaskId: id,
            reasoningSteps: reasoning_steps,
            output,
        });

        // Persist citations as their own rows. No-op for non-chat tasks
        // (ChatService checks the task's conversationId internally).
        if (citations && citations.length > 0) {
            await ChatService.persistCitations(id, citations);
        }

        return ResponseUtil.success(res, result.agentTask);
    }

    /**
     * Callback: update agent task status
     * PATCH /api/v1/agent-tasks/:id/status
     * Auth: requireAgentTokenAuth
     */
    static async updateStatus(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { status } = req.body;

        // Verify the agent can only operate on its own task
        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only update status for its own task',
                403,
                'FORBIDDEN',
            );
        }

        // COMPLETED is only reachable via POST /:id/response (atomic with response creation).
        // PENDING is the initial state and should only move forward.
        const validStatuses = ['IN_PROGRESS', 'FAILED'];

        if (!status || !validStatuses.includes(status)) {
            return ResponseUtil.error(
                res,
                `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
                400,
                'VALIDATION_ERROR',
            );
        }

        const agentTask = await AgentTaskService.updateAgentTaskStatus(
            id,
            status,
        );

        return ResponseUtil.success(res, agentTask);
    }

    /**
     * SSE stream for agent task progress
     * GET /api/v1/agent-tasks/:id/stream
     */
    static async streamTaskProgress(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<Response | void> {
        const { id } = req.params;

        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        try {
            const agentTask = await AgentTaskService.getAgentTaskById(id);
            if (!agentTask) {
                return ResponseUtil.error(
                    res,
                    'Agent task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify same organization
            if (agentTask.organizationId !== user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to stream this agent task',
                    403,
                    'FORBIDDEN',
                );
            }

            // Set SSE headers
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();

            // Check if task already completed (late join)
            if (agentTask.status === 'COMPLETED') {
                res.write(
                    `event: done\ndata: ${JSON.stringify({ agentTaskId: id, response: agentTask.response })}\n\n`,
                );
                return res.end();
            }

            // Send connected event
            res.write(
                `event: connected\ndata: ${JSON.stringify({ agentTaskId: id })}\n\n`,
            );

            // Register with SSE manager
            const client = {
                res,
                userId: user.id,
                connectedAt: new Date(),
            };
            sseManager.addClient(id, client);

            // Cleanup on disconnect
            req.on('close', () => {
                sseManager.removeClient(id, client);
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to establish SSE stream for agent task', {
                error: errorMessage,
                agentTaskId: id,
            });

            if (!res.headersSent) {
                return ResponseUtil.error(
                    res,
                    `Failed to establish stream: ${errorMessage}`,
                    500,
                    'INTERNAL_SERVER_ERROR',
                );
            }
        }
    }

    /**
     * Agent pushes stream events for a task
     * POST /api/v1/agent-tasks/:id/stream-events
     */
    static async pushStreamEvent(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { event, data } = req.body;

        // Verify the agent can only push events for its own task
        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only push events for its own task',
                403,
                'FORBIDDEN',
            );
        }

        const validEvents = [
            'thinking',
            'tool_use',
            'content_delta',
            'done',
            'error',
        ];

        if (!event || !validEvents.includes(event)) {
            return ResponseUtil.error(
                res,
                `Invalid event. Must be one of: ${validEvents.join(', ')}`,
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            sseManager.broadcast(id, event, data);

            return ResponseUtil.success(res, {
                delivered: sseManager.getClientCount(id),
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to push agent task stream event', {
                error: errorMessage,
                agentTaskId: id,
                event,
            });
            return ResponseUtil.error(
                res,
                `Failed to push stream event: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
