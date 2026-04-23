import {
    apiRequest,
    type Project,
    type CustomField,
    type DataType,
    type Section,
    type MembershipRole,
    type ProjectMember,
    type AccessLinkListItem,
} from './core';

// Project API functions
export const projectApi = {
    getProjectsByWorkspace: async (token: string, workspaceId: string) => {
        return apiRequest<Project[]>(
            `/api/v1/projects/workspace/${workspaceId}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    getProject: async (token: string, id: string) => {
        return apiRequest<Project>(`/api/v1/projects/${id}`, {
            method: 'GET',
            token,
        });
    },

    createProject: async (
        token: string,
        name: string,
        description?: string,
    ) => {
        return apiRequest<Project>('/api/v1/projects', {
            method: 'POST',
            token,
            body: JSON.stringify({ name, description }),
        });
    },

    updateProject: async (
        token: string,
        id: string,
        data: {
            name?: string;
            description?: string;
            order?: number;
        },
    ) => {
        return apiRequest<Project>(`/api/v1/projects/${id}`, {
            method: 'PATCH',
            token,
            body: JSON.stringify(data),
        });
    },

    deleteProject: async (token: string, id: string) => {
        return apiRequest<{ message: string }>(`/api/v1/projects/${id}`, {
            method: 'DELETE',
            token,
        });
    },

    archiveProject: async (token: string, id: string) => {
        return apiRequest<Project>(`/api/v1/projects/${id}/archive`, {
            method: 'PATCH',
            token,
        });
    },

    copyProject: async (token: string, id: string) => {
        return apiRequest<Project>(`/api/v1/projects/${id}/copy`, {
            method: 'POST',
            token,
        });
    },

    addMember: async (
        token: string,
        projectId: string,
        userId: string,
        role?: MembershipRole,
    ) => {
        return apiRequest<Project>(`/api/v1/projects/${projectId}/members`, {
            method: 'POST',
            token,
            body: JSON.stringify({ userId, role }),
        });
    },

    removeMember: async (token: string, projectId: string, userId: string) => {
        return apiRequest<Project>(
            `/api/v1/projects/${projectId}/members/${userId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    reorderProject: async (token: string, id: string, order: number) => {
        return apiRequest<Project>(`/api/v1/projects/${id}/reorder`, {
            method: 'PATCH',
            token,
            body: JSON.stringify({ order }),
        });
    },

    getAllProjects: async (
        token: string,
        options?: { search?: string; archived?: string },
    ) => {
        const searchParams = new URLSearchParams();
        if (options?.search) searchParams.set('search', options.search);
        if (options?.archived) searchParams.set('archived', options.archived);
        const query = searchParams.toString();
        return apiRequest<Project[]>(
            `/api/v1/projects/all${query ? `?${query}` : ''}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    lockProject: async (token: string, id: string) => {
        return apiRequest<Project>(`/api/v1/projects/${id}/lock`, {
            method: 'PATCH',
            token,
        });
    },

    unlockProject: async (token: string, id: string) => {
        return apiRequest<Project>(`/api/v1/projects/${id}/unlock`, {
            method: 'PATCH',
            token,
        });
    },

    getMembers: async (token: string, projectId: string) => {
        return apiRequest<ProjectMember[]>(
            `/api/v1/projects/${projectId}/members`,
            {
                method: 'GET',
                token,
            },
        );
    },

    updateMemberRole: async (
        token: string,
        projectId: string,
        userId: string,
        role: MembershipRole,
    ) => {
        return apiRequest<Project>(
            `/api/v1/projects/${projectId}/members/${userId}/role`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ role }),
            },
        );
    },

    listAccessLinks: async (
        token: string,
        projectId: string,
        params?: { status?: string },
    ) => {
        const searchParams = new URLSearchParams();
        if (params?.status) searchParams.set('status', params.status);
        const query = searchParams.toString();
        return apiRequest<AccessLinkListItem[]>(
            `/api/v1/projects/${projectId}/access-links${query ? `?${query}` : ''}`,
            {
                method: 'GET',
                token,
            },
        );
    },
};

// Custom Field API functions
export const customFieldApi = {
    getCustomFields: async (token: string, projectId: string) => {
        return apiRequest<CustomField[]>(
            `/api/v1/projects/${projectId}/custom-fields`,
            {
                method: 'GET',
                token,
            },
        );
    },

    createCustomField: async (
        token: string,
        projectId: string,
        data: {
            name: string;
            description?: string;
            defaultValue?: string;
            dataType: DataType;
            color?: string;
            required?: boolean;
            multiple?: boolean;
            order?: number;
            customOptions?: string[];
        },
    ) => {
        return apiRequest<CustomField>(
            `/api/v1/projects/${projectId}/custom-fields`,
            {
                method: 'POST',
                token,
                body: JSON.stringify(data),
            },
        );
    },

    updateCustomField: async (
        token: string,
        projectId: string,
        fieldId: string,
        data: {
            name?: string;
            description?: string;
            defaultValue?: string;
            dataType?: DataType;
            color?: string;
            required?: boolean;
            multiple?: boolean;
            order?: number;
            width?: number;
            customOptions?: string[];
        },
    ) => {
        return apiRequest<CustomField>(
            `/api/v1/projects/${projectId}/custom-fields/${fieldId}`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify(data),
            },
        );
    },

    deleteCustomField: async (
        token: string,
        projectId: string,
        fieldId: string,
    ) => {
        return apiRequest<void>(
            `/api/v1/projects/${projectId}/custom-fields/${fieldId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};

// Section API functions
export const sectionApi = {
    getSections: async (token: string, projectId: string) => {
        return apiRequest<Section[]>(`/api/v1/projects/${projectId}/sections`, {
            method: 'GET',
            token,
        });
    },

    createSection: async (token: string, projectId: string, name: string) => {
        return apiRequest<Section>(`/api/v1/projects/${projectId}/sections`, {
            method: 'POST',
            token,
            body: JSON.stringify({ name }),
        });
    },

    updateSection: async (
        token: string,
        projectId: string,
        sectionId: string,
        data: { name?: string; order?: number; color?: string | null },
    ) => {
        return apiRequest<Section>(
            `/api/v1/projects/${projectId}/sections/${sectionId}`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify(data),
            },
        );
    },

    deleteSection: async (
        token: string,
        projectId: string,
        sectionId: string,
    ) => {
        return apiRequest<{ deleted: boolean }>(
            `/api/v1/projects/${projectId}/sections/${sectionId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};

// Approval Workflow API functions
export const approvalApi = {
    submitTask: async (token: string, projectId: string, taskId: string) => {
        return apiRequest<import('./core').Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/submit`,
            {
                method: 'POST',
                token,
            },
        );
    },

    rejectTask: async (
        token: string,
        projectId: string,
        taskId: string,
        note?: string,
    ) => {
        return apiRequest<import('./core').Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/reject`,
            {
                method: 'POST',
                token,
                body: note ? JSON.stringify({ note }) : undefined,
            },
        );
    },

    reopenTask: async (token: string, projectId: string, taskId: string) => {
        return apiRequest<import('./core').Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/reopen`,
            {
                method: 'POST',
                token,
            },
        );
    },

    getWorkflow: async (token: string, projectId: string) => {
        return apiRequest<import('./core').ApprovalWorkflowStep[]>(
            `/api/v1/projects/${projectId}/approval-workflow`,
            {
                method: 'GET',
                token,
            },
        );
    },

    setWorkflow: async (
        token: string,
        projectId: string,
        steps: Array<{
            type: 'PREPARER' | 'REVIEWER';
            customFieldId: string;
            order: number;
        }>,
    ) => {
        return apiRequest<import('./core').ApprovalWorkflowStep[]>(
            `/api/v1/projects/${projectId}/approval-workflow`,
            {
                method: 'PUT',
                token,
                body: JSON.stringify({ steps }),
            },
        );
    },
};
