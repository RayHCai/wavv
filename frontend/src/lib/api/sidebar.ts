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
        items: { id: string; order: number }[],
    ) => {
        return apiRequest<{ message: string }>('/api/v1/sidebar/reorder', {
            method: 'PATCH',
            token,
            body: JSON.stringify({ items }),
        });
    },
};
