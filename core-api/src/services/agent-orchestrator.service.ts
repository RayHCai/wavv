import { config } from '../config/env';
import { logger } from '../utils/logger';

export interface OrchestratorTaskContext {
    documentIds?: string[];
    taskIds?: string[];
    projectIds?: string[];
}

export interface CreateOrchestratorTaskPayload {
    agentTaskId: string;
    authToken: string;
    task: string;
    context?: OrchestratorTaskContext;
}

export interface OrchestratorTaskResponse {
    success: boolean;
    message?: string;
}

export class AgentOrchestratorService {
    private static baseUrl = config.agentOrchestrator.baseUrl;

    /**
     * Send a new agent task to the agent-orchestrator-service for processing
     */
    static async createTask(
        payload: CreateOrchestratorTaskPayload,
    ): Promise<OrchestratorTaskResponse> {
        const url = `${this.baseUrl}/tasks`;

        logger.info('Sending task to Agent Orchestrator Service', {
            agentTaskId: payload.agentTaskId,
        });

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${config.agentOrchestrator.serviceSecret}`,
                },
                body: JSON.stringify(payload),
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(
                    `Agent Orchestrator Service returned ${response.status}: ${errorText}`,
                );
            }

            const data = (await response.json()) as OrchestratorTaskResponse;

            logger.info(
                'Task sent to Agent Orchestrator Service successfully',
                {
                    agentTaskId: payload.agentTaskId,
                },
            );

            return data;
        }
        catch (error) {
            logger.error('Failed to send task to Agent Orchestrator Service', {
                error: error instanceof Error ? error.message : error,
                agentTaskId: payload.agentTaskId,
            });
            throw error;
        }
    }
}
