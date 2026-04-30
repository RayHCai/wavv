import { apiRequest, type SidebarItem } from './core';

export const sidebarApi = {
    getItems: async (token: string) => {
        return apiRequest<SidebarItem[]>('/api/v1/sidebar', {
            method: 'GET',
            token,
        });
    },

    reorderTopLevel: async (
        token: string,
        items: { type: string; id: string; order: number }[],
    ) => {
        return apiRequest<{ message: string }>('/api/v1/sidebar/reorder', {
            method: 'PATCH',
            token,
            body: JSON.stringify({ items }),
        });
    },

    reorderWorkspaceProjects: async (
        token: string,
        workspaceId: string,
        projects: { projectId: string; order: number }[],
    ) => {
        return apiRequest<{ message: string }>(
            `/api/v1/sidebar/workspaces/${workspaceId}/reorder-projects`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ projects }),
            },
        );
    },

    moveProject: async (
        token: string,
        projectId: string,
        sourceWorkspaceId: string | null,
        targetWorkspaceId: string | null,
        targetOrder: number,
    ) => {
        return apiRequest<{ message: string }>('/api/v1/sidebar/move-project', {
            method: 'POST',
            token,
            body: JSON.stringify({
                projectId,
                sourceWorkspaceId,
                targetWorkspaceId,
                targetOrder,
            }),
        });
    },
};
