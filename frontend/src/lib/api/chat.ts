import {
    apiRequest,
    buildQs,
    SSE_API_URL,
    parseSSEStream,
    type Document,
    type Task,
} from './core';

// ─── Chat persistence types ──────────────────────────────────────────────────

export interface Citation {
    id: string;
    agentTaskId: string;
    conversationId: string;
    chunkId: string;
    documentId: string | null;
    documentName: string | null;
    pageNumber: number | null;
    sourceUrl: string | null;
    snippet: string | null;
    score: number | null;
    metadata: Record<string, unknown> | null;
    createdAt: string;
}

// ─── Agent Task Types ────────────────────────────────────────────────────────

export type AgentTaskStatus =
    | 'PENDING'
    | 'IN_PROGRESS'
    | 'COMPLETED'
    | 'FAILED'
    | 'INTERRUPTED';

export interface AgentTaskResponse {
    id: string;
    agentTaskId: string;
    reasoningSteps: Record<string, unknown> | null;
    output: string;
    createdAt: string;
    updatedAt: string;
}

export interface AgentTask {
    id: string;
    prompt: string;
    context: Record<string, unknown>;
    status: AgentTaskStatus;
    scopedToken: string;
    createdById: string;
    organizationId: string;
    conversationId: string | null;
    createdAt: string;
    updatedAt: string;
    createdBy: {
        id: string;
        email: string;
        firstName: string | null;
        lastName: string | null;
    };
    response: AgentTaskResponse | null;
    citations?: Citation[];
    outputDocument?: Document | null;
}

export interface ChatAgentTask extends AgentTask {
    conversationId: string | null;
    citations: Citation[];
}

export interface ChatConversation {
    id: string;
    title: string | null;
    createdById: string;
    organizationId: string;
    agentTasks: ChatAgentTask[];
    createdAt: string;
    updatedAt: string;
}

export interface CreateChatConversationResult {
    conversation: ChatConversation;
    agentTask: ChatAgentTask;
}

export interface SendChatMessageResult {
    agentTask: ChatAgentTask;
}

export type ChatTurnContext = Record<string, unknown>;

// ─── Dashboard types ─────────────────────────────────────────────────────────

export interface RecentItem {
    id: string;
    type: 'task' | 'project' | 'workspace';
    name: string;
    description?: string;
    parentName: string | null;
    parentId: string | null;
    workspaceName: string;
    workspaceId: string;
    status: string | null;
    updatedAt: string;
    icon: string;
}

export interface DashboardTask extends Task {
    project: {
        id: string;
        slug?: string;
        name: string;
        description?: string;
    };
}

export interface DashboardStats {
    totalTasks: number;
    pendingTasks: number;
    inProgressTasks: number;
    completedTasks: number;
    overdueTasks: number;
}

// ─── Chat API ────────────────────────────────────────────────────────────────

export const chatApi = {
    listConversations: async (token: string) => {
        return apiRequest<ChatConversation[]>('/api/v1/chats', {
            method: 'GET',
            token,
        });
    },

    getConversation: async (token: string, id: string) => {
        return apiRequest<ChatConversation>(`/api/v1/chats/${id}`, {
            method: 'GET',
            token,
        });
    },

    createConversation: async (
        token: string,
        params: {
            message: string;
            title?: string | null;
            context?: ChatTurnContext;
            previousTaskId?: string | null;
        },
    ) => {
        return apiRequest<CreateChatConversationResult>('/api/v1/chats', {
            method: 'POST',
            token,
            body: JSON.stringify(params),
        });
    },

    sendMessage: async (
        token: string,
        conversationId: string,
        params: {
            message: string;
            context?: ChatTurnContext;
            previousTaskId?: string | null;
        },
    ) => {
        return apiRequest<SendChatMessageResult>(
            `/api/v1/chats/${conversationId}/messages`,
            {
                method: 'POST',
                token,
                body: JSON.stringify(params),
            },
        );
    },

    deleteConversation: async (token: string, id: string) => {
        return apiRequest<{ message: string }>(`/api/v1/chats/${id}`, {
            method: 'DELETE',
            token,
        });
    },

    respondToHilRequest: async (
        token: string,
        agentTaskId: string,
        requestId: string,
        response: unknown,
    ) => {
        return apiRequest<{ message: string }>(
            `/api/v1/agent-tasks/${agentTaskId}/hil-requests/${requestId}/respond`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ response }),
            },
        );
    },
};

// ─── Agent Task API ──────────────────────────────────────────────────────────

export const agentTaskApi = {
    getAgentTasks: async (token: string) => {
        return apiRequest<AgentTask[]>('/api/v1/agent-tasks', {
            method: 'GET',
            token,
        });
    },

    createAgentTask: async (
        token: string,
        data: {
            prompt: string;
            context?: Record<string, unknown>;
            previousTaskId?: string | null;
        },
    ) => {
        return apiRequest<AgentTask>('/api/v1/agent-tasks', {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        });
    },

    getAgentTaskById: async (token: string, id: string) => {
        return apiRequest<AgentTask>(`/api/v1/agent-tasks/${id}`, {
            method: 'GET',
            token,
        });
    },

    interruptTask: async (
        token: string,
        id: string,
        body?: { reason?: string },
    ) => {
        return apiRequest<AgentTask>(`/api/v1/agent-tasks/${id}/interrupt`, {
            method: 'POST',
            token,
            body: JSON.stringify(body ?? {}),
        });
    },

    getTaskEvents: async (token: string, id: string) => {
        return apiRequest<{
            events: Array<{
                id: string;
                agentTaskId: string;
                eventId: string;
                sequence: number;
                type: string;
                data: unknown;
                createdAt: string;
            }>;
        }>(`/api/v1/agent-tasks/${id}/events`, {
            method: 'GET',
            token,
        });
    },

    connectTaskStream: (
        token: string,
        taskId: string,
        onEvent: (event: string, data: unknown, id?: string) => void,
        onError: (error: Error) => void,
        onClose: () => void,
        options?: { sinceSeq?: number },
    ): (() => void) => {
        const controller = new AbortController();
        const sinceSeq = options?.sinceSeq;
        const qs =
            sinceSeq !== undefined && sinceSeq > 0
                ? `?sinceSeq=${encodeURIComponent(String(sinceSeq))}`
                : '';
        const url = `${SSE_API_URL}/api/v1/agent-tasks/${taskId}/stream${qs}`;

        const headers: Record<string, string> = {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
        };
        if (sinceSeq !== undefined && sinceSeq > 0) {
            headers['Last-Event-ID'] = String(sinceSeq);
        }

        fetch(url, {
            headers,
            signal: controller.signal,
        })
            .then((response) => {
                if (!response.ok) {
                    throw new Error(
                        `SSE connection failed: ${response.status}`,
                    );
                }
                if (!response.body) {
                    throw new Error('No response body for SSE stream');
                }

                const reader = response.body.getReader();
                parseSSEStream(
                    reader,
                    (event, rawData, id) => {
                        try {
                            const data = JSON.parse(rawData);
                            onEvent(event, data, id);
                        } catch {
                            onEvent(event, rawData, id);
                        }
                    },
                    onError,
                    onClose,
                );
            })
            .catch((err) => {
                if (err.name !== 'AbortError') {
                    onError(err);
                }
            });

        return () => controller.abort();
    },
};

// ─── Dashboard API ───────────────────────────────────────────────────────────

export const dashboardApi = {
    getMyTasks: async (token: string, page: number = 1, limit: number = 5) => {
        const qs = buildQs({ page, limit });
        return apiRequest<DashboardTask[]>(`/api/v1/dashboard/my-tasks${qs}`, {
            method: 'GET',
            token,
        });
    },

    getRecentItems: async (token: string, limit?: number) => {
        const params = limit ? `?limit=${limit}` : '';
        return apiRequest<RecentItem[]>(`/api/v1/dashboard/recent${params}`, {
            method: 'GET',
            token,
        });
    },

    getCalendarTasks: async (
        token: string,
        startDate?: string,
        endDate?: string,
    ) => {
        const params = new URLSearchParams();
        if (startDate) params.append('startDate', startDate);
        if (endDate) params.append('endDate', endDate);
        const queryString = params.toString() ? `?${params.toString()}` : '';
        return apiRequest<DashboardTask[]>(
            `/api/v1/dashboard/calendar${queryString}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    getStats: async (token: string) => {
        return apiRequest<DashboardStats>('/api/v1/dashboard/stats', {
            method: 'GET',
            token,
        });
    },
};
