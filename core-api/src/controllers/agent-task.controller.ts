import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { AgentTaskService } from '@/services/agent-task.service';
import { AgentOrchestratorService } from '@/services/agent-orchestrator.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';

export class AgentTaskController {
    /**
     * Create a new agent task
     * POST /api/v1/agent-tasks
     * Auth: requireUserAuth
     */
    static async createAgentTask(req: ServiceAuthRequest, res: Response) {
        const { prompt, context, userId, organizationId } = req.body;

        if (!prompt || typeof prompt !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: prompt',
                400,
                'VALIDATION_ERROR',
            );
        }

        // Support both authenticated and unauthenticated requests
        let createdById: string;
        let orgId: string;

        if (req.clerkUserId) {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }
            createdById = user.id;
            orgId = user.organizationId;
        }
        else {
            // TODO: temporary — accept userId and organizationId from body
            if (!userId || !organizationId) {
                return ResponseUtil.error(
                    res,
                    'Missing required fields: userId and organizationId (required when unauthenticated)',
                    400,
                    'VALIDATION_ERROR',
                );
            }
            createdById = userId;
            orgId = organizationId;
        }

        // Create the agent task (includes scoped token generation)
        const agentTask = await AgentTaskService.createAgentTask({
            prompt,
            context: context ?? {},
            createdById,
            organizationId: orgId,
        });

        // Send task to agent-orchestrator-service
        try {
            await AgentOrchestratorService.createTask({
                agentTaskId: agentTask.id,
                authToken: agentTask.scopedToken,
                task: prompt,
                context: context ?? {},
            });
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
     * Auth: requireUserAuth
     */
    static async getAgentTaskById(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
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

        if (agentTask.organizationId !== user.organizationId) {
            return ResponseUtil.error(
                res,
                'You do not have permission to view this agent task',
                403,
                'FORBIDDEN',
            );
        }

        return ResponseUtil.success(res, agentTask);
    }

    /**
     * Callback: agent-orchestrator submits a response
     * POST /api/v1/agent-tasks/:id/response
     * Auth: requireAgentTokenAuth
     */
    static async submitResponse(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { reasoning_steps, output } = req.body;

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

        const validStatuses = ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'FAILED'];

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
}
