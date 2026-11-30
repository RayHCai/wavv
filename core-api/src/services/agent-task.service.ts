import crypto from 'crypto';
import { AgentTaskStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateAgentTaskParams {
    prompt: string;
    context?: Record<string, any>;
    createdById: string;
    organizationId: string;
    /**
     * Parent chat conversation this task belongs to. Set when the task
     * was created from the chat panel; null for ad-hoc tasks (MCP,
     * internal scripts, etc.).
     */
    conversationId?: string | null;
    /**
     * When set, this task is a continuation of a previously-interrupted
     * run. Core-api stores the link; the caller decides whether to also
     * seed prompt/context from the prior task's event log.
     */
    previousTaskId?: string | null;
}

export interface CreateAgentTaskResponseParams {
    agentTaskId: string;
    reasoningSteps?: Record<string, any>;
    output: string;
}

const AGENT_TASK_INCLUDE = {
    createdBy: {
        select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
        },
    },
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
};

export class AgentTaskService {
    /**
     * Generate a cryptographically random scoped token
     */
    private static generateScopedToken(): string {
        return crypto.randomBytes(32).toString('hex');
    }

    /**
     * Create a new agent task with a scoped auth token
     */
    static async createAgentTask(params: CreateAgentTaskParams) {
        try {
            const scopedToken = this.generateScopedToken();

            const agentTask = await prisma.agentTask.create({
                data: {
                    prompt: params.prompt,
                    context: params.context ?? {},
                    status: AgentTaskStatus.PENDING,
                    scopedToken,
                    createdById: params.createdById,
                    organizationId: params.organizationId,
                    conversationId: params.conversationId ?? null,
                    previousTaskId: params.previousTaskId ?? null,
                },
                include: AGENT_TASK_INCLUDE,
            });

            logger.info('Created new agent task', {
                agentTaskId: agentTask.id,
                createdById: params.createdById,
                organizationId: params.organizationId,
            });

            return agentTask;
        }
        catch (error) {
            logger.error('Error creating agent task', { error });
            throw error;
        }
    }

    /**
     * Get an agent task by ID
     */
    static async getAgentTaskById(agentTaskId: string) {
        return prisma.agentTask.findUnique({
            where: { id: agentTaskId },
            include: AGENT_TASK_INCLUDE,
        });
    }

    /**
     * Get all agent tasks for an organization
     */
    static async getAgentTasksByOrganization(organizationId: string) {
        return prisma.agentTask.findMany({
            where: { organizationId },
            include: AGENT_TASK_INCLUDE,
            orderBy: { createdAt: 'desc' },
        });
    }

    /**
     * Update agent task status
     */
    static async updateAgentTaskStatus(
        agentTaskId: string,
        status: AgentTaskStatus,
    ) {
        const agentTask = await prisma.agentTask.update({
            where: { id: agentTaskId },
            data: { status },
            include: AGENT_TASK_INCLUDE,
        });

        logger.info('Updated agent task status', {
            agentTaskId,
            status,
        });

        return agentTask;
    }

    /**
     * Return prior completed turns for the task's conversation.
     *
     * Used by the agent runtime to build multi-turn LLM context.
     * Returns an empty array when the task has no conversation
     * (ad-hoc / non-chat tasks).
     */
    static async getConversationContext(agentTaskId: string) {
        const task = await prisma.agentTask.findUnique({
            where: { id: agentTaskId },
            select: { conversationId: true },
        });

        if (!task?.conversationId) return [];

        const priorTasks = await prisma.agentTask.findMany({
            where: {
                conversationId: task.conversationId,
                status: AgentTaskStatus.COMPLETED,
                id: { not: agentTaskId },
                response: { isNot: null },
            },
            orderBy: { createdAt: 'asc' },
            take: 50,
            select: {
                prompt: true,
                response: { select: { output: true } },
            },
        });

        return priorTasks
            .filter((t) => t.response?.output)
            .map((t) => ({
                prompt: t.prompt,
                response: t.response!.output,
            }));
    }

    /**
     * Find an agent task by its scoped token (for callback authentication)
     */
    static async findByScopedToken(scopedToken: string) {
        return prisma.agentTask.findUnique({
            where: { scopedToken },
            include: AGENT_TASK_INCLUDE,
        });
    }

    /**
     * Create a response for an agent task and mark task as COMPLETED
     */
    static async createAgentTaskResponse(
        params: CreateAgentTaskResponseParams,
    ) {
        const result = await prisma.$transaction(async (tx) => {
            const response = await tx.agentTaskResponse.create({
                data: {
                    agentTaskId: params.agentTaskId,
                    reasoningSteps: params.reasoningSteps ?? Prisma.JsonNull,
                    output: params.output,
                },
            });

            const agentTask = await tx.agentTask.update({
                where: { id: params.agentTaskId },
                data: { status: AgentTaskStatus.COMPLETED },
                include: AGENT_TASK_INCLUDE,
            });

            return { response, agentTask };
        });

        logger.info('Created agent task response', {
            agentTaskId: params.agentTaskId,
            responseId: result.response.id,
        });

        return result;
    }
}
