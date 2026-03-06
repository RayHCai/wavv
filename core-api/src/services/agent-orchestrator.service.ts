import { config } from '../config/env';
import { logger } from '../utils/logger';

export interface CreateOrchestratorTaskPayload {
    agent_task_id: string;
    scoped_token: string;
    task: string;
    context: Record<string, any>;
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
            agentTaskId: payload.agent_task_id,
        });

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Service-Secret': config.agentOrchestrator.serviceSecret,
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
                    agentTaskId: payload.agent_task_id,
                },
            );

            return data;
        }
        catch (error) {
            logger.error('Failed to send task to Agent Orchestrator Service', {
                error,
                agentTaskId: payload.agent_task_id,
            });
            throw error;
        }
    }
}
