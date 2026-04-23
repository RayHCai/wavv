import { apiRequest, type Workspace, type WorkspaceProject } from './core';

export const workspaceApi = {
    getWorkspaces: async (token: string) => {
        return apiRequest<Workspace[]>('/api/v1/workspaces', {
            method: 'GET',
            token,
        });
    },

    getWorkspace: async (token: string, id: string) => {
        return apiRequest<Workspace>(`/api/v1/workspaces/${id}`, {
            method: 'GET',
            token,
        });
    },

    createWorkspace: async (
        token: string,
        name: string,
        description?: string,
    ) => {
        return apiRequest<Workspace>('/api/v1/workspaces', {
            method: 'POST',
            token,
            body: JSON.stringify({ name, description }),
        });
    },

    updateWorkspace: async (
        token: string,
        id: string,
        data: { name?: string; description?: string; order?: number },
    ) => {
        return apiRequest<Workspace>(`/api/v1/workspaces/${id}`, {
            method: 'PATCH',
            token,
            body: JSON.stringify(data),
        });
    },

    deleteWorkspace: async (token: string, id: string) => {
        return apiRequest<{ message: string; workspaceId: string }>(
            `/api/v1/workspaces/${id}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    addProjectToWorkspace: async (
        token: string,
        workspaceId: string,
        projectId: string,
    ) => {
        return apiRequest<WorkspaceProject>(
            `/api/v1/workspaces/${workspaceId}/projects`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ projectId }),
            },
        );
    },

    removeProjectFromWorkspace: async (
        token: string,
        workspaceId: string,
        projectId: string,
    ) => {
        return apiRequest<{ message: string }>(
            `/api/v1/workspaces/${workspaceId}/projects/${projectId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    reorderWorkspace: async (token: string, id: string, order: number) => {
        return apiRequest<Workspace>(`/api/v1/workspaces/${id}/reorder`, {
            method: 'PATCH',
            token,
            body: JSON.stringify({ order }),
        });
    },

    getMembers: async (token: string, workspaceId: string) => {
        return apiRequest<unknown[]>(
            `/api/v1/workspaces/${workspaceId}/members`,
            { method: 'GET', token },
        );
    },

    addMember: async (
        token: string,
        workspaceId: string,
        userId: string,
        role?: string,
    ) => {
        return apiRequest<Workspace>(
            `/api/v1/workspaces/${workspaceId}/members`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ userId, role }),
            },
        );
    },

    removeMember: async (
        token: string,
        workspaceId: string,
        userId: string,
    ) => {
        return apiRequest<Workspace>(
            `/api/v1/workspaces/${workspaceId}/members/${userId}`,
            { method: 'DELETE', token },
        );
    },

    updateMemberRole: async (
        token: string,
        workspaceId: string,
        userId: string,
        role: string,
    ) => {
        return apiRequest<Workspace>(
            `/api/v1/workspaces/${workspaceId}/members/${userId}/role`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ role }),
            },
        );
    },
};
