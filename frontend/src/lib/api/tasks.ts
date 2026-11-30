import { apiRequest, type Task, type Comment } from './core';

// Task API functions
export const taskApi = {
    getTasksByProject: async (token: string, projectId: string) => {
        return apiRequest<Task[]>(`/api/v1/projects/${projectId}/tasks`, {
            method: 'GET',
            token,
        });
    },

    getTask: async (token: string, projectId: string, id: string) => {
        return apiRequest<Task>(`/api/v1/projects/${projectId}/tasks/${id}`, {
            method: 'GET',
            token,
        });
    },

    createTask: async (
        token: string,
        projectId: string,
        data: {
            name: string;
            description?: string;
            dueAt?: string;
            customFields?: Record<string, string | number | null>;
            sectionId?: string;
        },
    ) => {
        return apiRequest<Task>(`/api/v1/projects/${projectId}/tasks`, {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        });
    },

    updateTask: async (
        token: string,
        projectId: string,
        id: string,
        data: {
            name?: string;
            description?: string;
            dueAt?: string | null;
            sectionId?: string | null;
            customFields?: Record<string, string | number | null>;
        },
    ) => {
        return apiRequest<Task>(`/api/v1/projects/${projectId}/tasks/${id}`, {
            method: 'PATCH',
            token,
            body: JSON.stringify(data),
        });
    },

    deleteTask: async (token: string, projectId: string, id: string) => {
        return apiRequest<{ message: string }>(
            `/api/v1/projects/${projectId}/tasks/${id}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    copyTask: async (token: string, projectId: string, taskId: string) => {
        return apiRequest<Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/copy`,
            {
                method: 'POST',
                token,
            },
        );
    },

    reorderTasks: async (
        token: string,
        projectId: string,
        orders: Array<{ id: string; order: number }>,
    ) => {
        return apiRequest<{ message: string }>(
            `/api/v1/projects/${projectId}/tasks/reorder`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ orders }),
            },
        );
    },

    changeDueDate: async (
        token: string,
        projectId: string,
        taskId: string,
        dueAt: string | null,
    ) => {
        return apiRequest<Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/due-date`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ dueAt }),
            },
        );
    },

    attachFile: async (
        token: string,
        projectId: string,
        taskId: string,
        documentId: string,
    ) => {
        return apiRequest<Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/files`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ documentId }),
            },
        );
    },

    removeFile: async (
        token: string,
        projectId: string,
        taskId: string,
        documentId: string,
    ) => {
        return apiRequest<Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/files/${documentId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    toggleWatch: async (token: string, projectId: string, taskId: string) => {
        return apiRequest<{ watching: boolean }>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/watch`,
            { method: 'POST', token },
        );
    },

    getWatchStatus: async (
        token: string,
        projectId: string,
        taskId: string,
    ) => {
        return apiRequest<{ watching: boolean }>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/watch`,
            { method: 'GET', token },
        );
    },
};

// Task Comment API functions
export const taskCommentApi = {
    getCommentsByTask: async (
        token: string,
        projectId: string,
        taskId: string,
    ) => {
        return apiRequest<Comment[]>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments`,
            {
                method: 'GET',
                token,
            },
        );
    },

    createComment: async (
        token: string,
        projectId: string,
        taskId: string,
        data: {
            comment: string;
            parentId?: string;
            linkedFileIds?: string[];
        },
    ) => {
        return apiRequest<Comment>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({
                    comment: data.comment,
                    parentCommentId: data.parentId,
                    linkedFileIds: data.linkedFileIds,
                }),
            },
        );
    },

    getComment: async (
        token: string,
        projectId: string,
        taskId: string,
        id: string,
    ) => {
        return apiRequest<Comment>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${id}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    toggleReaction: async (
        token: string,
        projectId: string,
        taskId: string,
        commentId: string,
        emoji: string,
    ) => {
        return apiRequest<{
            action: 'added' | 'removed';
        }>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${commentId}/reactions`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ emoji }),
            },
        );
    },

    setResolvedStatus: async (
        token: string,
        projectId: string,
        taskId: string,
        id: string,
        resolved: boolean,
    ) => {
        return apiRequest<Comment>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${id}/resolved`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ resolved }),
            },
        );
    },

    resolveComment: async (
        token: string,
        projectId: string,
        taskId: string,
        id: string,
    ) => {
        return taskCommentApi.setResolvedStatus(
            token,
            projectId,
            taskId,
            id,
            true,
        );
    },

    reopenComment: async (
        token: string,
        projectId: string,
        taskId: string,
        id: string,
    ) => {
        return taskCommentApi.setResolvedStatus(
            token,
            projectId,
            taskId,
            id,
            false,
        );
    },

    updateComment: async (
        token: string,
        projectId: string,
        taskId: string,
        id: string,
        comment: string,
    ) => {
        return apiRequest<Comment>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${id}`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ comment }),
            },
        );
    },

    deleteComment: async (
        token: string,
        projectId: string,
        taskId: string,
        id: string,
    ) => {
        return apiRequest<{ message: string }>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${id}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    linkFiles: async (
        token: string,
        projectId: string,
        taskId: string,
        commentId: string,
        documentIds: string[],
    ) => {
        return apiRequest<Comment>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${commentId}/files`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ documentIds }),
            },
        );
    },

    unlinkFile: async (
        token: string,
        projectId: string,
        taskId: string,
        commentId: string,
        documentId: string,
    ) => {
        return apiRequest<Comment>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/comments/${commentId}/files/${documentId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};
