import { parseSSEStream } from './sse-parser';

// Use relative URLs so Next.js rewrites can proxy to backend
const API_BASE_URL =
    typeof window !== 'undefined'
        ? ''
        : process.env.NEXT_PUBLIC_API_BASE_URL || '';

// Direct URL for SSE streaming — bypasses the Next.js rewrite proxy which
// buffers responses and prevents real-time event delivery.
const SSE_API_URL = process.env.NEXT_PUBLIC_API_BASE_URL || '';

// TypeScript Types
export interface User {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
}

export type OrganizationRole = 'ADMIN' | 'MEMBER' | 'GUEST';
export type MembershipRole = 'OWNER' | 'MEMBER' | 'GUEST';

export interface Organization {
    id: string;
    name: string;
    slug?: string;
}

export interface OrganizationDetails {
    id: string;
    name: string;
    slug?: string;
    createdAt: string;
    updatedAt: string;
    userLimit?: number | null;
    documentLimit?: number | null;
    chatLimit?: number | null;
    _count: {
        documents: number;
        users: number;
        chatConversations: number;
    };
    users: Array<{
        id: string;
        email: string;
        firstName?: string;
        lastName?: string;
        organizationRole: OrganizationRole;
        guestExpiresAt?: string | null;
        createdAt: string;
    }>;
}

export interface MeResponse {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
    clerkId?: string;
    organizationRole: OrganizationRole;
    organizationId: string;
    organization: Organization | null;
    guestExpiresAt?: string | null;
}

export interface WorkspaceProject {
    id: string;
    order: number;
    workspaceId: string;
    projectId: string;
    project: Project;
    createdAt: string;
}

export interface Workspace {
    id: string;
    name: string;
    description?: string;
    isPersonal?: boolean;
    ownerId: string;
    createdAt: string;
    updatedAt: string;
    workspaceProjects?: WorkspaceProject[];
    progress?: number;
}

export interface Project {
    id: string;
    slug?: string;
    name: string;
    description?: string;
    isArchived: boolean;
    isLocked: boolean;
    lockedAt?: string | null;
    createdAt: string;
    updatedAt: string;
    owners: User[];
    members: User[];
}

/** Returns the URL segment for a workspace — 'my-workspace' for personal, id for others */
export function workspaceUrlSegment(
    workspace: Pick<Workspace, 'id' | 'isPersonal'>,
): string {
    return workspace.isPersonal ? 'my-workspace' : workspace.id;
}

export interface Document {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status: string;
}

export type ApprovalStatus = 'IN_PREPARATION' | 'IN_REVIEW' | 'COMPLETED';

export type ApprovalRole = 'NONE' | 'PREPARER' | 'REVIEWER';

export interface ApprovalChainEntry {
    role: 'PREPARER' | 'REVIEWER';
    customFieldId: string;
    stepOrder: number;
    user: (User & { clerkId?: string }) | null;
}

/** Project-level workflow step as returned by GET/PUT /projects/:projectId/approval-workflow */
export interface ApprovalWorkflowStep {
    id: string;
    type: 'PREPARER' | 'REVIEWER';
    order: number;
    customFieldId: string;
    projectId: string;
    customField: {
        id: string;
        name: string;
        dataType: DataType;
    };
    createdAt: string;
    updatedAt: string;
}

export interface Section {
    id: string;
    name: string;
    order: number;
    color?: string | null;
    projectId: string;
    createdAt: string;
    updatedAt: string;
}

export interface Task {
    id: string;
    slug?: string;
    taskNumber?: number | null;
    name: string;
    description?: string;
    projectId: string;
    sectionId?: string;
    section?: { id: string; name: string };
    order: number;
    dueAt?: string;
    // Approval workflow fields
    approvalStatus: ApprovalStatus;
    currentStepIndex: number;
    createdAt: string;
    updatedAt: string;
    project: {
        id: string;
        description?: string;
    };
    approvalChain?: ApprovalChainEntry[];
    linkedFiles: Document[];
    customFieldValues?: CustomFieldValue[];
    comments?: Comment[];
    attachments?: TaskAttachment[];
}

export interface CustomFieldValue {
    id: string;
    value: string;
    customFieldId: string;
    customField: {
        id: string;
        name: string;
        dataType: DataType;
        required: boolean;
        order: number;
        customOptions?: string[];
    };
}

export type DataType =
    | 'STRING'
    | 'NUMBER'
    | 'TASK'
    | 'USER'
    | 'DATE'
    | 'DOCUMENT'
    | 'CUSTOM';

export interface CustomField {
    id: string;
    name: string;
    description?: string;
    defaultValue: string;
    dataType: DataType;
    color?: string;
    required: boolean;
    multiple: boolean;
    order: number;
    width: number;
    customOptions?: string[];
    projectId: string;
    createdAt: string;
    updatedAt: string;
}

export interface TaskCommentReaction {
    id: string;
    emoji: string;
    userId: string;
    user: User;
    commentId: string;
    createdAt: string;
}

export interface Comment {
    id: string;
    comment: string;
    createdAt: string;
    updatedAt: string;
    user: User;
    resolved: boolean;
    resolvedBy?: User;
    replies?: Comment[];
    reactions?: TaskCommentReaction[];
    parentId?: string;
}

export interface TaskAttachment {
    id: string;
    name: string;
    url: string;
    type: string;
    size: number;
    uploadedAt: string;
    uploadedBy: User;
}

export interface OrganizationMember {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
    organizationRole: OrganizationRole;
    guestExpiresAt?: string | null;
    createdAt: string;
}

export interface ApiResponse<T = any> {
    success: boolean;
    data?: T;
    error?: {
        message: string;
        code?: string;

        details?: any;
    };
    meta?: {
        timestamp: string;
        path: string;
        method: string;
    };
}

export async function apiRequest<T = any>(
    endpoint: string,
    options: RequestInit & { token?: string } = {},
): Promise<ApiResponse<T>> {
    const { token, ...fetchOptions } = options;

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(fetchOptions.headers as Record<string, string>),
    };

    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        ...fetchOptions,
        headers,
    });

    // Check if response is JSON before parsing
    const contentType = response.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
        throw new Error(
            `Expected JSON response but got ${
                contentType || 'unknown'
            }. This usually means the API endpoint is not found (404).`,
        );
    }

    let data;
    try {
        data = await response.json();
    } catch (parseError) {
        console.error('Failed to parse JSON response:', parseError);
        throw new Error(`Failed to parse response: ${response.statusText}`);
    }

    if (!response.ok) {
        // Log the error response for debugging
        console.warn('API Error Response:', {
            status: response.status,
            statusText: response.statusText,
            data,
            endpoint,
            dataKeys: data ? Object.keys(data) : 'null/undefined',
            dataType: typeof data,
        });

        // Handle various error response formats
        let errorMessage = 'An error occurred';

        if (data && typeof data === 'object') {
            // Check for nested error.message
            if (
                data.error &&
                typeof data.error === 'object' &&
                data.error.message
            ) {
                errorMessage = data.error.message;
            }
            // Check for error as string
            else if (data.error && typeof data.error === 'string') {
                errorMessage = data.error;
            }
            // Check for direct message property
            else if (data.message && typeof data.message === 'string') {
                errorMessage = data.message;
            }
            // If data exists but has no recognizable error format
            else if (Object.keys(data).length > 0) {
                errorMessage = `API error (${response.status}): ${response.statusText || 'Unknown error'}`;
            }
            // Empty object
            else {
                errorMessage = `API error (${response.status}): ${response.statusText || 'Unknown error'}`;
            }
        } else {
            errorMessage = `API error (${response.status}): ${response.statusText || 'Unknown error'}`;
        }

        const err = new Error(errorMessage) as Error & { code?: string };
        if (data?.error && typeof data.error === 'object' && data.error.code) {
            err.code = data.error.code;
        }
        throw err;
    }

    return data;
}

// User API functions
export const userApi = {
    getMe: async (token: string) => {
        return apiRequest<MeResponse>('/api/v1/users/me', {
            method: 'GET',
            token,
        });
    },

    updateProfile: async (
        token: string,
        data: { firstName?: string; lastName?: string },
    ) => {
        return apiRequest<MeResponse>('/api/v1/users/me', {
            method: 'PATCH',
            token,
            body: JSON.stringify(data),
        });
    },

    completeOnboarding: async (
        token: string,
        data: {
            email: string;
            firstName?: string;
            lastName?: string;
            organizationName: string;
        },
    ) => {
        return apiRequest<{
            organization: Organization;
            user: MeResponse;
            workspace: { id: string; name: string; isPersonal: boolean };
        }>('/api/v1/users/me/complete-onboarding', {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        });
    },

    joinOrganization: async (
        token: string,
        data: {
            email: string;
            firstName?: string;
            lastName?: string;
            organizationId: string;
        },
    ) => {
        return apiRequest<MeResponse>('/api/v1/users/me/join-organization', {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        });
    },

    abandonOnboarding: async (token: string) => {
        return apiRequest('/api/v1/users/me/abandon-onboarding', {
            method: 'POST',
            token,
        });
    },
};

// Organization API functions
export const organizationApi = {
    createOrganization: async (token: string, name: string) => {
        return apiRequest('/api/v1/organizations', {
            method: 'POST',
            token,
            body: JSON.stringify({ name }),
        });
    },

    inviteMember: async (
        token: string,
        organizationId: string,
        email: string,
        firstName?: string,
        lastName?: string,
    ) => {
        return apiRequest<AccessLink>(
            `/api/v1/organizations/${organizationId}/access-links/member`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ email, firstName, lastName }),
            },
        );
    },

    getMembers: async (token: string, organizationId: string) => {
        return apiRequest<OrganizationMember[]>(
            `/api/v1/organizations/${organizationId}/members`,
            {
                method: 'GET',
                token,
            },
        );
    },

    updateMemberRole: async (
        token: string,
        organizationId: string,
        userId: string,
        role: OrganizationRole,
    ) => {
        return apiRequest<OrganizationMember>(
            `/api/v1/organizations/${organizationId}/users/${userId}/role`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ role }),
            },
        );
    },

    removeMember: async (
        token: string,
        organizationId: string,
        userId: string,
    ) => {
        return apiRequest(
            `/api/v1/organizations/${organizationId}/users/${userId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },

    getOrganization: async (token: string, organizationId: string) => {
        return apiRequest<OrganizationDetails>(
            `/api/v1/organizations/${organizationId}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    renameOrganization: async (
        token: string,
        organizationId: string,
        name: string,
    ) => {
        return apiRequest<OrganizationDetails>(
            `/api/v1/organizations/${organizationId}`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify({ name }),
            },
        );
    },

    updateDetails: async (
        token: string,
        organizationId: string,
        data: { industry?: string; size?: string; description?: string },
    ) => {
        return apiRequest<OrganizationDetails>(
            `/api/v1/organizations/${organizationId}/details`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify(data),
            },
        );
    },

    updateLimits: async (
        token: string,
        organizationId: string,
        data: {
            userLimit?: number | null;
            documentLimit?: number | null;
            chatLimit?: number | null;
        },
    ) => {
        return apiRequest<OrganizationDetails>(
            `/api/v1/organizations/${organizationId}/limits`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify(data),
            },
        );
    },

    listAccessLinks: async (
        token: string,
        organizationId: string,
        params?: { type?: string; status?: string },
    ) => {
        const searchParams = new URLSearchParams();
        if (params?.type) searchParams.set('type', params.type);
        if (params?.status) searchParams.set('status', params.status);
        const query = searchParams.toString();
        return apiRequest<AccessLinkListItem[]>(
            `/api/v1/organizations/${organizationId}/access-links${query ? `?${query}` : ''}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    resendInvite: async (
        token: string,
        organizationId: string,
        linkId: string,
    ) => {
        return apiRequest(
            `/api/v1/organizations/${organizationId}/access-links/${linkId}/resend`,
            {
                method: 'POST',
                token,
            },
        );
    },

    archiveInvite: async (
        token: string,
        organizationId: string,
        linkId: string,
    ) => {
        return apiRequest(
            `/api/v1/organizations/${organizationId}/access-links/${linkId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};

// SharePoint API functions
export const sharepointApi = {
    getSites: async (token: string) => {
        return apiRequest<{
            sites: Array<{
                id: string;
                name: string;
                displayName: string;
                webUrl: string;
                description?: string;
                createdDateTime: string;
                lastModifiedDateTime: string;
            }>;
        }>('/api/v1/sharepoint/sites', {
            method: 'GET',
            token,
        });
    },

    saveSelectedSites: async (
        token: string,
        sites: Array<{ id: string; name: string; webUrl: string }>,
    ) => {
        return apiRequest<{
            selectedSites: Array<{
                id: string;
                siteId: string;
                siteName: string;
                webUrl: string;
            }>;
        }>('/api/v1/sharepoint/sites/selected', {
            method: 'POST',
            token,
            body: JSON.stringify({ sites }),
        });
    },

    getSelectedSites: async (token: string) => {
        return apiRequest<{
            selectedSites: Array<{
                id: string;
                siteId: string;
                siteName: string;
                webUrl: string;
            }>;
        }>('/api/v1/sharepoint/sites/selected', {
            method: 'GET',
            token,
        });
    },
};

// Sign-up request API functions
export const signupRequestApi = {
    createRequest: async (data: {
        name: string;
        email: string;
        organization: string;
        message?: string;
    }) => {
        return apiRequest('/api/v1/signup-requests', {
            method: 'POST',
            body: JSON.stringify(data),
        });
    },
};

// Workspace API functions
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
};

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
        return apiRequest<Task>(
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
        return apiRequest<Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/reject`,
            {
                method: 'POST',
                token,
                body: note ? JSON.stringify({ note }) : undefined,
            },
        );
    },

    reopenTask: async (token: string, projectId: string, taskId: string) => {
        return apiRequest<Task>(
            `/api/v1/projects/${projectId}/tasks/${taskId}/reopen`,
            {
                method: 'POST',
                token,
            },
        );
    },

    getWorkflow: async (token: string, projectId: string) => {
        return apiRequest<ApprovalWorkflowStep[]>(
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
        return apiRequest<ApprovalWorkflowStep[]>(
            `/api/v1/projects/${projectId}/approval-workflow`,
            {
                method: 'PUT',
                token,
                body: JSON.stringify({ steps }),
            },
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

// Dashboard types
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

// ─── Chat persistence types ──────────────────────────────────────────────────

/**
 * One citation row. Stable fields are columns in the DB; `metadata` is a
 * JSONB bucket for render-only extras the agent wants to attach (bbox for
 * PDF highlights, section headers, jurisdictions, etc.). The agent runtime
 * owns the metadata shape.
 */
export interface Citation {
    id: string;
    agentTaskId: string;
    conversationId: string;
    chunkId: string;
    documentId: string | null;
    documentName: string | null;
    pageNumber: number | null;
    snippet: string | null;
    score: number | null;
    metadata: Record<string, unknown> | null;
    createdAt: string;
}

/**
 * A chat turn = an AgentTask that belongs to a conversation. The user's
 * prompt lives on `AgentTask.prompt`, the assistant's response on
 * `response.output`, and its citations on `citations[]`. There is no
 * separate ChatMessage model.
 *
 * This type extends the core AgentTask shape with the chat-relevant
 * includes that the server eager-loads (response + citations).
 */
export interface ChatAgentTask extends AgentTask {
    conversationId: string | null;
    citations: Citation[];
}

export interface ChatConversation {
    id: string;
    title: string | null;
    createdById: string;
    organizationId: string;
    /**
     * Turns in the thread, oldest first. Each is an AgentTask with its
     * response + citations already included.
     */
    agentTasks: ChatAgentTask[];
    createdAt: string;
    updatedAt: string;
}

// Chunk types (returned by /api/v1/retrieve and worker service lookups)
export interface ChunkDetail {
    chunk_id: string;
    document_id: string;
    content: string;
    page_number: number | null;
    section_header: string | null;
    doc_type: string;
    tax_year: number;
    parent_id: string | null;
    sibling_index: number | null;
    total_siblings: number | null;
    sharepoint_site_id: string | null;
    entity_name?: string;
    original_filename?: string;
    filer_code?: string;
    binder_code?: string;
    document_number?: string;
    is_table?: boolean;
}

// Access Link API functions
export interface AccessLink {
    id: string;
    type: string;
    active: boolean;
    expiresAt: string | null;
    email: string;
    project: {
        id: string;
        name: string;
    } | null;
}

export interface AccessLinkListItem {
    id: string;
    type: 'MEMBER' | 'GUEST';
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    status: 'pending' | 'accepted' | 'expired' | 'archived';
    expiresAt: string | null;
    createdAt: string;
    accessedAt?: string | null;
    createdBy: {
        id: string;
        email: string;
        firstName?: string | null;
        lastName?: string | null;
    } | null;
    usedBy?: {
        id: string;
        email: string;
        firstName?: string | null;
        lastName?: string | null;
    } | null;
    project?: {
        id: string;
        name: string;
    } | null;
}

export interface ProjectMember {
    id: string;
    clerkId: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    organizationRole: OrganizationRole;
    projectRole: MembershipRole;
    membershipId: string;
}

export const accessLinkApi = {
    getAccessLink: async (linkId: string) => {
        const response = await apiRequest<AccessLink>(
            `/api/v1/access-links/${linkId}`,
            {
                method: 'GET',
            },
        );
        return response;
    },

    acceptAccessLink: async (
        token: string,
        linkId: string,
        data: {
            email: string;
            firstName: string;
            lastName: string;
            clerkId: string;
        },
    ) => {
        const response = await apiRequest<{ message: string }>(
            `/api/v1/access-links/${linkId}/accept`,
            {
                method: 'POST',
                token,
                body: JSON.stringify(data),
            },
        );
        return response;
    },
};

// Dashboard API functions
export const dashboardApi = {
    getMyTasks: async (token: string) => {
        return apiRequest<DashboardTask[]>('/api/v1/dashboard/my-tasks', {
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

// Organization Document API functions
export interface OrganizationDocument {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status:
        | 'UPLOADING'
        | 'PROCESSING'
        | 'EMBEDDING'
        | 'READY'
        | 'FAILED'
        | 'FAILED_CORRUPTED'
        | 'FAILED_UNSUPPORTED'
        | 'FAILED_TOO_LARGE'
        | 'FAILED_PROCESSING'
        | 'FAILED_EMBEDDING'
        | 'DELETING'
        | 'DELETED';
    source?: 'SHAREPOINT' | 'TAX_LIBRARY' | 'USER_UPLOAD' | 'WAVV';
    createdAt: string;
    updatedAt: string;
    sharepointSite?: {
        siteName: string;
    };
}

export interface OrganizationDocumentsResponse {
    documents: OrganizationDocument[];
}

export interface DocumentDetail extends OrganizationDocument {
    sourceType?: string;
    sourceUrl?: string;
    organizationId?: string;
    chunks?: Array<{
        id: string;
        content: string;
        metadata?: Record<string, unknown>;
    }>;
}

export const documentsApi = {
    getOrganizationDocuments: async (token: string, organizationId: string) => {
        return apiRequest<
            OrganizationDocument[] | OrganizationDocumentsResponse
        >(`/api/v1/documents/organization/${organizationId}`, {
            method: 'GET',
            token,
        });
    },

    getDocument: async (token: string, documentId: string) => {
        return apiRequest<{ document: DocumentDetail }>(
            `/api/v1/documents/${documentId}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    retryDocument: async (token: string, documentId: string) => {
        return apiRequest<OrganizationDocument>(
            `/api/v1/documents/${documentId}/reprocess`,
            {
                method: 'POST',
                token,
            },
        );
    },

    reembedDocument: async (
        token: string,
        documentId: string,
        resume = false,
    ) => {
        return apiRequest<OrganizationDocument>(
            `/api/v1/documents/${documentId}/reembed`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ resume }),
            },
        );
    },
};

// Job types
export type ServiceJobStatus =
    | 'PENDING'
    | 'IN_PROGRESS'
    | 'COMPLETED'
    | 'FAILED';
export type DocumentStatusPhase = 'UPLOADING' | 'PROCESSING' | 'EMBEDDING';

export interface ServiceJobChild {
    id: string;
    jobName: string;
    status: ServiceJobStatus;
    createdAt: string;
}

export interface ServiceJob {
    id: string;
    jobName: string;
    description: string;
    status: ServiceJobStatus;
    documentStatusPhase: DocumentStatusPhase | null;
    triggeredBy: string;
    documentId: string | null;
    organizationId: string;
    parentJobId: string | null;
    sharepointSiteId: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
    organization: {
        id: string;
        name: string;
    };
    parentJob: {
        id: string;
        jobName: string;
    } | null;
    childJobs: ServiceJobChild[];
}

export const jobsApi = {
    getJobsByDocument: async (token: string, documentId: string) => {
        return apiRequest<ServiceJob[]>(
            `/api/v1/jobs/by-document/${documentId}`,
            {
                method: 'GET',
                token,
            },
        );
    },
};

// Tax Library Document types
export interface TaxLibraryDocument {
    id: string;
    organizationId: string;
    documentId: string;
    createdAt: string;
    updatedAt: string;
    document: {
        id: string;
        filename: string;
        originalName: string;
        filesize: number;
        mimeType: string;
        status: string;
        createdAt: string;
        updatedAt: string;
        uploadedByUser: {
            id: string;
            email: string;
        } | null;
        sharepointSite: {
            id: string;
            siteId: string;
            siteName: string;
        } | null;
    };
}

export interface TaxLibraryDocumentsResponse {
    taxLibraryDocuments: TaxLibraryDocument[];
}

// Tax Library API functions
export const taxLibraryApi = {
    getOrganizationDocuments: async (token: string, organizationId: string) => {
        return apiRequest<TaxLibraryDocumentsResponse>(
            `/api/v1/tax-library-documents/organization/${organizationId}`,
            {
                method: 'GET',
                token,
            },
        );
    },

    uploadDocument: async (
        token: string,
        organizationId: string,
        file: File,
    ) => {
        // Step 1: Get signed S3 upload URL from Core API
        const uploadUrlResponse = await fetch(
            `${API_BASE_URL}/api/v1/documents/upload`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    files: [file.name],
                    organizationId,
                    source: 'library',
                }),
            },
        );

        if (!uploadUrlResponse.ok) {
            throw new Error('Failed to get upload URL');
        }

        const uploadUrlData = await uploadUrlResponse.json();
        const uploadInfo = uploadUrlData.data.uploadUrls?.[0];

        if (!uploadInfo?.url) {
            throw new Error('No signed URL returned from server');
        }

        const signedUrl = uploadInfo.url;

        // Step 2: Upload file directly to S3 using the signed URL
        const s3Response = await fetch(signedUrl, {
            method: 'PUT',
            headers: {
                'Content-Type': file.type || 'application/octet-stream',
            },
            body: file,
        });

        if (!s3Response.ok) {
            throw new Error('Failed to upload file to S3');
        }

        return uploadUrlData;
    },

    deleteDocument: async (token: string, documentId: string) => {
        return apiRequest<{ message: string }>(
            `/api/v1/tax-library-documents/${documentId}`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};

export interface DocumentSearchResult {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status: string;
    source: string;
    createdAt: string;
}

export const documentApi = {
    /** Search documents within the user's organization by name */
    search: async (token: string, query: string, limit = 20) => {
        return apiRequest<DocumentSearchResult[]>(
            `/api/v1/documents/search?q=${encodeURIComponent(query)}&limit=${limit}`,
            { method: 'GET', token },
        );
    },

    /** Upload a file for a task: gets a presigned S3 URL, puts the file, returns the documentId. */
    uploadForTask: async (
        token: string,
        organizationId: string,
        file: File,
    ): Promise<string> => {
        const res = await fetch(`${API_BASE_URL}/api/v1/documents/upload`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                files: [file.name],
                organizationId,
                source: 'task',
            }),
        });
        if (!res.ok) throw new Error('Failed to get upload URL');
        const json = await res.json();
        const uploadInfo = json.data.uploadUrls?.[0];
        if (!uploadInfo?.url) throw new Error('No signed URL returned');

        const s3Res = await fetch(uploadInfo.url, {
            method: 'PUT',
            headers: {
                'Content-Type': file.type || 'application/octet-stream',
            },
            body: file,
        });
        if (!s3Res.ok) throw new Error('Failed to upload file to S3');

        return uploadInfo.documentId as string;
    },

    getDownloadUrl: async (token: string, documentId: string) => {
        return apiRequest<{
            signedS3Url: string;
            filename: string;
            originalName: string;
        }>(`/api/v1/documents/${documentId}/download-url`, {
            method: 'GET',
            token,
        });
    },

    listForOrganization: async (token: string, organizationId: string) => {
        return apiRequest<{ documents: Document[] }>(
            `/api/v1/documents/organization/${organizationId}`,
            { method: 'GET', token },
        );
    },
};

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
    /** Parent chat conversation id, or null for non-chat tasks (MCP, etc.). */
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
    /** Populated when loaded via chat endpoints. */
    citations?: Citation[];
}

// ─── Chat API ────────────────────────────────────────────────────────────────

/**
 * Response from `chatApi.createConversation` — returns both the new
 * conversation and the first agent task so the frontend can start
 * streaming immediately.
 */
export interface CreateChatConversationResult {
    conversation: ChatConversation;
    agentTask: ChatAgentTask;
}

/**
 * Response from `chatApi.sendMessage` — just the new agent task. The
 * caller already has the conversation context locally.
 */
export interface SendChatMessageResult {
    agentTask: ChatAgentTask;
}

/**
 * Optional context forwarded to the agent runtime. Stored on
 * `AgentTask.context` jsonb. Frontend uses this to pass the current page's
 * workspace/project/task ids and any feature flags.
 */
export type ChatTurnContext = Record<string, unknown>;

export const chatApi = {
    /**
     * GET /api/v1/chats
     * List the authenticated user's conversations, newest activity first.
     */
    listConversations: async (token: string) => {
        return apiRequest<ChatConversation[]>('/api/v1/chats', {
            method: 'GET',
            token,
        });
    },

    /**
     * GET /api/v1/chats/:id
     * Full conversation including all messages.
     */
    getConversation: async (token: string, id: string) => {
        return apiRequest<ChatConversation>(`/api/v1/chats/${id}`, {
            method: 'GET',
            token,
        });
    },

    /**
     * POST /api/v1/chats
     * Create a new conversation, persist the first user message, and
     * dispatch the agent task in one shot.
     */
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

    /**
     * POST /api/v1/chats/:id/messages
     * Append a message to an existing conversation. Returns the persisted
     * message + the agent task that will produce its response — subscribe
     * to `agentTask.id` for streaming. Pass ``previousTaskId`` to mark
     * the new task as a continuation of an interrupted run.
     */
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

    /**
     * DELETE /api/v1/chats/:id
     */
    deleteConversation: async (token: string, id: string) => {
        return apiRequest<{ message: string }>(`/api/v1/chats/${id}`, {
            method: 'DELETE',
            token,
        });
    },

    /**
     * POST /api/v1/agent-tasks/:agentTaskId/hil-requests/:requestId/respond
     *
     * Submit the user's reply to a Human-In-the-Loop prompt the agent
     * raised mid-run. The agent's long-poll on `/await` resolves with this
     * payload and execution resumes.
     */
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
    /**
     * GET /api/v1/agent-tasks
     * Returns all agent tasks for the authenticated user's organization.
     */
    getAgentTasks: async (token: string) => {
        return apiRequest<AgentTask[]>('/api/v1/agent-tasks', {
            method: 'GET',
            token,
        });
    },

    /**
     * POST /api/v1/agent-tasks
     * Creates a new agent task and dispatches it to the agent orchestrator.
     * When ``previousTaskId`` is set, the new task is recorded as a
     * continuation of an interrupted run.
     */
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

    /**
     * GET /api/v1/agent-tasks/:id
     * Returns a single agent task by ID (must belong to the user's organization).
     */
    getAgentTaskById: async (token: string, id: string) => {
        return apiRequest<AgentTask>(`/api/v1/agent-tasks/${id}`, {
            method: 'GET',
            token,
        });
    },

    /**
     * POST /api/v1/agent-tasks/:id/interrupt
     * Marks a running task INTERRUPTED. The SSE stream emits an
     * `interrupted` event and closes; subsequent callbacks from the
     * agent runtime are rejected with 409.
     */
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

    /**
     * GET /api/v1/agent-tasks/:id/events
     * Returns the persisted streaming event log for a task (for replay
     * or for seeding a continuation task).
     */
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

    /**
     * Connect to an SSE stream for an agent task.
     * Returns a cleanup function to abort the connection.
     *
     * Pass ``sinceSeq`` to resume from a specific per-task sequence
     * number — the server replays any events with ``sequence > sinceSeq``
     * before attaching the live broadcast subscription. Combined with
     * frontend-side ``eventId`` deduping, this makes page refreshes and
     * transient disconnects lossless.
     */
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
        // Standard SSE resume header — also honored by core-api alongside
        // the ?sinceSeq query param.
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

// ─── Admin API ──────────────────────────────────────────────────────────────

export interface AdminStats {
    totalOrganizations: number;
    totalUsers: number;
    totalDocuments: number;
    totalAgentTasks: number;
    totalProjects: number;
    totalTasks: number;
    totalWorkspaces: number;
}

export interface AdminOrganization {
    id: string;
    name: string;
    slug: string;
    active: boolean;
    industry: string | null;
    size: string | null;
    createdAt: string;
    _count: {
        users: number;
        documents: number;
        workspaces: number;
        projects: number;
        chatConversations: number;
    };
}

export interface AdminOrganizationDetail {
    id: string;
    name: string;
    slug: string;
    active: boolean;
    industry: string | null;
    size: string | null;
    description: string | null;
    createdAt: string;
    updatedAt: string;
    users: Array<{
        id: string;
        email: string;
        firstName: string;
        lastName: string;
        organizationRole: OrganizationRole;
        createdAt: string;
        guestExpiresAt: string | null;
    }>;
    workspaces: Array<{
        id: string;
        name: string;
        isPersonal: boolean;
        createdAt: string;
        _count: { projects: number; memberships: number };
    }>;
    _count: {
        documents: number;
        chatConversations: number;
        projects: number;
        serviceJobs: number;
        agentTasks: number;
    };
}

export interface AdminUser {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    organizationRole: OrganizationRole;
    organizationId: string;
    createdAt: string;
    organization: { id: string; name: string };
}

export interface AdminDocument {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status: string;
    source: string;
    createdAt: string;
    organization: { id: string; name: string };
}

export const adminApi = {
    getStats: async (token: string) => {
        return apiRequest<AdminStats>('/api/v1/admin/stats', {
            method: 'GET',
            token,
        });
    },

    searchOrganizations: async (token: string, search = '', limit = 20) => {
        return apiRequest<AdminOrganization[]>(
            `/api/v1/admin/organizations?search=${encodeURIComponent(search)}&limit=${limit}`,
            { method: 'GET', token },
        );
    },

    getOrganization: async (token: string, id: string) => {
        return apiRequest<AdminOrganizationDetail>(
            `/api/v1/admin/organizations/${id}`,
            { method: 'GET', token },
        );
    },

    searchUsers: async (token: string, search = '', limit = 20) => {
        return apiRequest<AdminUser[]>(
            `/api/v1/admin/users?search=${encodeURIComponent(search)}&limit=${limit}`,
            { method: 'GET', token },
        );
    },

    searchDocuments: async (token: string, search = '', limit = 20) => {
        return apiRequest<AdminDocument[]>(
            `/api/v1/admin/documents?search=${encodeURIComponent(search)}&limit=${limit}`,
            { method: 'GET', token },
        );
    },

    deleteDocument: async (token: string, id: string) => {
        return apiRequest<{ message: string; documentId: string }>(
            `/api/v1/admin/documents/${id}`,
            { method: 'DELETE', token },
        );
    },

    listOrganizations: async (
        token: string,
        params?: {
            page?: number;
            limit?: number;
            search?: string;
            active?: boolean;
        },
    ) => {
        const searchParams = new URLSearchParams();
        if (params?.page) searchParams.set('page', String(params.page));
        if (params?.limit) searchParams.set('limit', String(params.limit));
        if (params?.search) searchParams.set('search', params.search);
        if (params?.active !== undefined)
            searchParams.set('active', String(params.active));
        const qs = searchParams.toString();
        return apiRequest<{
            organizations: AdminOrganization[];
            total: number;
            page: number;
            limit: number;
        }>(`/api/v1/admin/organizations${qs ? `?${qs}` : ''}`, {
            method: 'GET',
            token,
        });
    },

    updateOrganization: async (
        token: string,
        organizationId: string,
        data: Record<string, unknown>,
    ) => {
        return apiRequest<AdminOrganizationDetail>(
            `/api/v1/admin/organizations/${organizationId}`,
            { method: 'PATCH', token, body: JSON.stringify(data) },
        );
    },

    createOrganization: async (token: string, data: { name: string }) => {
        return apiRequest<AdminOrganization>('/api/v1/admin/organizations', {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        });
    },

    addUserToOrganization: async (
        token: string,
        organizationId: string,
        data: {
            email: string;
            firstName?: string;
            lastName?: string;
            role?: string;
        },
    ) =>
        apiRequest<{
            id: string;
            email: string;
            firstName: string;
            lastName: string;
            organizationRole: string;
            createdAt: string;
        }>(`/api/v1/admin/organizations/${organizationId}/users`, {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        }),

    createAccessLink: async (
        token: string,
        organizationId: string,
        data: { email: string; firstName?: string; lastName?: string },
    ) =>
        apiRequest<{
            id: string;
            type: string;
            email: string;
            expiresAt: string;
            organizationId: string;
        }>(`/api/v1/admin/organizations/${organizationId}/access-links`, {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        }),
};

// ── Admin Dashboard API (password-based auth, separate from Clerk-based adminApi) ──

export interface AdminDashboardStats {
    totalOrganizations: number;
    activeOrganizations: number;
    totalUsers: number;
    totalDocuments: number;
    totalProjects: number;
    totalServiceJobs: number;
    activeServiceJobs: number;
    totalCrawlSources: number;
    activeCrawlCycles: number;
    totalUrls: number;
}

export interface AdminDashboardOrg {
    id: string;
    name: string;
    slug: string;
    active: boolean;
    industry?: string;
    size?: string;
    createdAt: string;
    updatedAt: string;
    userLimit?: number | null;
    documentLimit?: number | null;
    _count: {
        users: number;
        documents: number;
        projects: number;
    };
}

export interface AdminDashboardOrgDetail {
    id: string;
    name: string;
    slug: string;
    active: boolean;
    industry?: string;
    size?: string;
    createdAt: string;
    updatedAt: string;
    userLimit?: number | null;
    documentLimit?: number | null;
    users: Array<{
        id: string;
        email: string;
        firstName: string;
        lastName: string;
        organizationRole: OrganizationRole;
        createdAt: string;
        guestExpiresAt?: string | null;
    }>;
    _count: {
        users: number;
        documents: number;
        projects: number;
        workspaces: number;
        serviceJobs: number;
        agentTasks: number;
    };
}

export interface AdminDashboardServiceJob {
    id: string;
    jobName: string;
    description: string;
    status: string;
    triggeredBy: string;
    createdAt: string;
    updatedAt: string;
    failureReason?: string | null;
    organization: { id: string; name: string };
    document?: { id: string; originalName: string } | null;
    _count: { childJobs: number };
}

export interface AdminDashboardCrawlSource {
    id: string;
    name: string;
    domain: string;
    seedUrls: string[];
    crawlTier: string;
    suspended: boolean;
    createdAt: string;
    _count: { urls: number; cycles: number };
}

export interface AdminDashboardCrawlCycle {
    id: string;
    status: string;
    startedAt: string;
    endedAt?: string | null;
    triggeredBy: string;
    budgetMaxPages: number;
    pagesVisited: number;
    failureReason?: string | null;
    source: { id: string; name: string; domain: string };
    createdAt: string;
}

export interface AdminDashboardOrgMember {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    organizationRole: OrganizationRole;
    createdAt: string;
    guestExpiresAt?: string | null;
}

export interface AdminDashboardAccessLink {
    id: string;
    email: string;
    type: string;
    status: string;
    createdAt: string;
    expiresAt?: string | null;
}

export interface AdminDashboardAgentTask {
    id: string;
    prompt: string;
    status: string;
    createdAt: string;
    createdBy: {
        id: string;
        email: string;
        firstName: string;
        lastName: string;
    };
    response?: { id: string } | null;
    conversationId?: string | null;
}

export interface AdminDashboardChat {
    id: string;
    title?: string;
    createdAt: string;
    updatedAt: string;
    createdBy: {
        id: string;
        email: string;
        firstName: string;
        lastName: string;
    };
    _count: { agentTasks: number };
}

export interface AdminDashboardUrlRegistryEntry {
    id: string;
    url: string;
    domain: string;
    pathParts: string[];
    urlType: string;
    renderMode: string;
    status: string;
    lastHttpStatus?: number | null;
    lastCrawledAt?: string | null;
    consecutiveFails: number;
    discoveryDepth: number;
    createdAt: string;
    source: { id: string; name: string; domain: string };
}

export interface AdminDashboardIdempotencyToken {
    id: string;
    token: string;
    operationType: string;
    resourceId: string;
    result?: unknown;
    expiresAt: string;
    createdAt: string;
}

function buildQs(
    params: Record<string, string | number | boolean | undefined>,
): string {
    const sp = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) {
        if (val !== undefined && val !== '') sp.set(key, String(val));
    }
    const qs = sp.toString();
    return qs ? `?${qs}` : '';
}

export const adminDashboardApi = {
    // ── Auth ──────────────────────────────────────────────────────────
    login: async (password: string) => {
        return apiRequest<{ token: string }>('/api/v1/admin-dashboard/login', {
            method: 'POST',
            body: JSON.stringify({ password }),
        });
    },

    // ── Stats ─────────────────────────────────────────────────────────
    getStats: async (token: string) => {
        return apiRequest<AdminDashboardStats>(
            '/api/v1/admin-dashboard/stats',
            {
                method: 'GET',
                token,
            },
        );
    },

    // ── Organization CRUD ─────────────────────────────────────────────
    listOrganizations: async (
        token: string,
        params?: {
            page?: number;
            limit?: number;
            search?: string;
            active?: boolean;
        },
    ) => {
        const qs = buildQs({
            page: params?.page,
            limit: params?.limit,
            search: params?.search,
            active: params?.active,
        });
        return apiRequest<AdminDashboardOrg[]>(
            `/api/v1/admin-dashboard/organizations${qs}`,
            { method: 'GET', token },
        );
    },

    getOrganization: async (token: string, orgId: string) => {
        return apiRequest<AdminDashboardOrgDetail>(
            `/api/v1/admin-dashboard/organizations/${orgId}`,
            { method: 'GET', token },
        );
    },

    createOrganization: async (token: string, data: { name: string }) => {
        return apiRequest<AdminDashboardOrg>(
            '/api/v1/admin-dashboard/organizations',
            { method: 'POST', token, body: JSON.stringify(data) },
        );
    },

    renameOrganization: async (token: string, orgId: string, name: string) => {
        return apiRequest(`/api/v1/admin-dashboard/organizations/${orgId}`, {
            method: 'PATCH',
            token,
            body: JSON.stringify({ name }),
        });
    },

    deleteOrganization: async (token: string, orgId: string) => {
        return apiRequest(`/api/v1/admin-dashboard/organizations/${orgId}`, {
            method: 'DELETE',
            token,
        });
    },

    // ── Per-org Documents ─────────────────────────────────────────────
    getOrgDocuments: async (token: string, orgId: string) => {
        return apiRequest<{ documents: AdminDocument[] }>(
            `/api/v1/admin-dashboard/organizations/${orgId}/documents`,
            { method: 'GET', token },
        );
    },

    reEmbedOrgDocument: async (token: string, orgId: string, docId: string) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/documents/${docId}/re-embed`,
            { method: 'POST', token },
        );
    },

    reProcessOrgDocument: async (
        token: string,
        orgId: string,
        docId: string,
    ) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/documents/${docId}/re-process`,
            { method: 'POST', token },
        );
    },

    deleteOrgDocument: async (token: string, orgId: string, docId: string) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/documents/${docId}`,
            { method: 'DELETE', token },
        );
    },

    renameOrgDocument: async (
        token: string,
        orgId: string,
        docId: string,
        originalName: string,
    ) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/documents/${docId}`,
            { method: 'PATCH', token, body: JSON.stringify({ originalName }) },
        );
    },

    // ── Per-org Users ─────────────────────────────────────────────────
    getOrgMembers: async (token: string, orgId: string) => {
        return apiRequest<AdminDashboardOrgMember[]>(
            `/api/v1/admin-dashboard/organizations/${orgId}/members`,
            { method: 'GET', token },
        );
    },

    removeOrgMember: async (token: string, orgId: string, userId: string) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/members/${userId}`,
            { method: 'DELETE', token },
        );
    },

    updateOrgMemberRole: async (
        token: string,
        orgId: string,
        userId: string,
        role: OrganizationRole,
    ) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/members/${userId}`,
            { method: 'PATCH', token, body: JSON.stringify({ role }) },
        );
    },

    // ── Per-org Access Links (Invitations) ────────────────────────────
    getOrgAccessLinks: async (token: string, orgId: string) => {
        return apiRequest<AdminDashboardAccessLink[]>(
            `/api/v1/admin-dashboard/organizations/${orgId}/access-links`,
            { method: 'GET', token },
        );
    },

    createOrgAccessLink: async (
        token: string,
        orgId: string,
        data: { email: string; firstName?: string; lastName?: string },
    ) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/access-links`,
            { method: 'POST', token, body: JSON.stringify(data) },
        );
    },

    deleteOrgAccessLink: async (
        token: string,
        orgId: string,
        linkId: string,
    ) => {
        return apiRequest(
            `/api/v1/admin-dashboard/organizations/${orgId}/access-links/${linkId}`,
            { method: 'DELETE', token },
        );
    },

    // ── Per-org Agent Tasks & Chats ───────────────────────────────────
    getOrgAgentTasks: async (
        token: string,
        orgId: string,
        params?: { page?: number; limit?: number },
    ) => {
        const qs = buildQs({ page: params?.page, limit: params?.limit });
        return apiRequest<AdminDashboardAgentTask[]>(
            `/api/v1/admin-dashboard/organizations/${orgId}/agent-tasks${qs}`,
            { method: 'GET', token },
        );
    },

    getOrgChats: async (
        token: string,
        orgId: string,
        params?: { page?: number; limit?: number },
    ) => {
        const qs = buildQs({ page: params?.page, limit: params?.limit });
        return apiRequest<AdminDashboardChat[]>(
            `/api/v1/admin-dashboard/organizations/${orgId}/chats${qs}`,
            { method: 'GET', token },
        );
    },

    // ── Service Jobs (system-wide) ────────────────────────────────────
    getAllServiceJobs: async (
        token: string,
        params?: { page?: number; limit?: number; status?: string },
    ) => {
        const qs = buildQs({
            page: params?.page,
            limit: params?.limit,
            status: params?.status,
        });
        return apiRequest<AdminDashboardServiceJob[]>(
            `/api/v1/admin-dashboard/service-jobs${qs}`,
            { method: 'GET', token },
        );
    },

    // ── WAVV Documents ────────────────────────────────────────────────
    getWavvDocuments: async (
        token: string,
        params?: {
            page?: number;
            limit?: number;
            search?: string;
            status?: string;
        },
    ) => {
        const qs = buildQs({
            page: params?.page,
            limit: params?.limit,
            search: params?.search,
            status: params?.status,
        });
        return apiRequest<AdminDocument[]>(
            `/api/v1/admin-dashboard/wavv-documents${qs}`,
            { method: 'GET', token },
        );
    },

    reEmbedWavvDocument: async (token: string, docId: string) => {
        return apiRequest(
            `/api/v1/admin-dashboard/wavv-documents/${docId}/re-embed`,
            { method: 'POST', token },
        );
    },

    reProcessWavvDocument: async (token: string, docId: string) => {
        return apiRequest(
            `/api/v1/admin-dashboard/wavv-documents/${docId}/re-process`,
            { method: 'POST', token },
        );
    },

    deleteWavvDocument: async (token: string, docId: string) => {
        return apiRequest(`/api/v1/admin-dashboard/wavv-documents/${docId}`, {
            method: 'DELETE',
            token,
        });
    },

    renameWavvDocument: async (
        token: string,
        docId: string,
        originalName: string,
    ) => {
        return apiRequest(`/api/v1/admin-dashboard/wavv-documents/${docId}`, {
            method: 'PATCH',
            token,
            body: JSON.stringify({ originalName }),
        });
    },

    // ── Crawling ──────────────────────────────────────────────────────
    getCrawlSources: async (token: string) => {
        return apiRequest<AdminDashboardCrawlSource[]>(
            '/api/v1/admin-dashboard/crawl-sources',
            { method: 'GET', token },
        );
    },

    getCrawlCycles: async (
        token: string,
        params?: { sourceId?: string; status?: string; limit?: number },
    ) => {
        const qs = buildQs({
            sourceId: params?.sourceId,
            status: params?.status,
            limit: params?.limit,
        });
        return apiRequest<AdminDashboardCrawlCycle[]>(
            `/api/v1/admin-dashboard/crawl-cycles${qs}`,
            { method: 'GET', token },
        );
    },

    triggerCrawl: async (
        token: string,
        sourceId: string,
        data?: { crawlType?: string; overrideUrls?: string[] },
    ) => {
        return apiRequest<AdminDashboardCrawlCycle>(
            `/api/v1/admin-dashboard/crawl-sources/${sourceId}/trigger`,
            { method: 'POST', token, body: JSON.stringify(data || {}) },
        );
    },

    triggerGeneralCrawl: async (token: string) => {
        return apiRequest<{ dispatched: number }>(
            `/api/v1/admin-dashboard/crawl/trigger-all`,
            { method: 'POST', token },
        );
    },

    // ── URL Registry ──────────────────────────────────────────────────
    getUrlRegistry: async (
        token: string,
        params?: {
            page?: number;
            limit?: number;
            sourceId?: string;
            domain?: string;
            urlType?: string;
            search?: string;
        },
    ) => {
        const qs = buildQs({
            page: params?.page,
            limit: params?.limit,
            sourceId: params?.sourceId,
            domain: params?.domain,
            urlType: params?.urlType,
            search: params?.search,
        });
        return apiRequest<AdminDashboardUrlRegistryEntry[]>(
            `/api/v1/admin-dashboard/url-registry${qs}`,
            { method: 'GET', token },
        );
    },

    createUrlRegistryEntry: async (
        token: string,
        data: {
            url: string;
            sourceId: string;
            urlType?: string;
            renderMode?: string;
        },
    ) => {
        return apiRequest<AdminDashboardUrlRegistryEntry>(
            '/api/v1/admin-dashboard/url-registry',
            { method: 'POST', token, body: JSON.stringify(data) },
        );
    },

    updateUrlRegistryEntry: async (
        token: string,
        id: string,
        data: Record<string, unknown>,
    ) => {
        return apiRequest<AdminDashboardUrlRegistryEntry>(
            `/api/v1/admin-dashboard/url-registry/${id}`,
            { method: 'PATCH', token, body: JSON.stringify(data) },
        );
    },

    deleteUrlRegistryEntry: async (token: string, id: string) => {
        return apiRequest(`/api/v1/admin-dashboard/url-registry/${id}`, {
            method: 'DELETE',
            token,
        });
    },

    // ── Idempotency Tokens ────────────────────────────────────────────
    getIdempotencyTokens: async (
        token: string,
        params?: { page?: number; limit?: number; operationType?: string },
    ) => {
        const qs = buildQs({
            page: params?.page,
            limit: params?.limit,
            operationType: params?.operationType,
        });
        return apiRequest<AdminDashboardIdempotencyToken[]>(
            `/api/v1/admin-dashboard/idempotency-tokens${qs}`,
            { method: 'GET', token },
        );
    },
};

// Guest Request types and API functions
export type GuestRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface GuestRequest {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
    status: GuestRequestStatus;
    note?: string;
    expiresAt?: string | null;
    projectId: string;
    project: { id: string; name: string; slug?: string };
    organizationId: string;
    requestedBy: User;
    reviewedBy?: User | null;
    reviewedAt?: string | null;
    createdAt: string;
    updatedAt: string;
}

export const guestRequestApi = {
    create: async (
        token: string,
        data: {
            email: string;
            firstName?: string;
            lastName?: string;
            projectId: string;
            note?: string;
            expiresAt?: string;
        },
    ) => {
        return apiRequest<GuestRequest>('/api/v1/guest-requests', {
            method: 'POST',
            token,
            body: JSON.stringify(data),
        });
    },

    list: async (token: string, status?: GuestRequestStatus) => {
        const params = status ? `?status=${status}` : '';
        return apiRequest<GuestRequest[]>(`/api/v1/guest-requests${params}`, {
            method: 'GET',
            token,
        });
    },

    getById: async (token: string, id: string) => {
        return apiRequest<GuestRequest>(`/api/v1/guest-requests/${id}`, {
            method: 'GET',
            token,
        });
    },

    approve: async (token: string, id: string) => {
        return apiRequest<GuestRequest>(
            `/api/v1/guest-requests/${id}/approve`,
            {
                method: 'PATCH',
                token,
            },
        );
    },

    reject: async (token: string, id: string) => {
        return apiRequest<GuestRequest>(`/api/v1/guest-requests/${id}/reject`, {
            method: 'PATCH',
            token,
        });
    },
};

export const brandingApi = {
    getBranding: async (token: string, organizationId: string) => {
        return apiRequest<{
            logoUrl: string | null;
            logoS3Key: string | null;
            faviconS3Key: string | null;
            brandColor: string | null;
            accentColor: string | null;
        }>(`/api/v1/organizations/${organizationId}/branding`, {
            token,
        });
    },

    updateBranding: async (
        token: string,
        organizationId: string,
        data: { brandColor?: string; accentColor?: string },
    ) => {
        return apiRequest<void>(
            `/api/v1/organizations/${organizationId}/branding`,
            {
                method: 'PATCH',
                token,
                body: JSON.stringify(data),
            },
        );
    },

    getLogoUploadUrl: async (
        token: string,
        organizationId: string,
        contentType: string,
    ) => {
        return apiRequest<{ uploadUrl: string; key: string }>(
            `/api/v1/organizations/${organizationId}/branding/logo-upload-url`,
            {
                method: 'POST',
                token,
                body: JSON.stringify({ contentType }),
            },
        );
    },

    deleteLogo: async (token: string, organizationId: string) => {
        return apiRequest<void>(
            `/api/v1/organizations/${organizationId}/branding/logo`,
            {
                method: 'DELETE',
                token,
            },
        );
    },
};
