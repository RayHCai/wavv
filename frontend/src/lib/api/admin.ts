import { apiRequest, buildQs, type OrganizationRole } from './core';

// ─── Admin API (Clerk-based auth) ────────────────────────────────────────────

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

// ── Admin Dashboard API (password-based auth) ────────────────────────────────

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

export const adminDashboardApi = {
    login: async (password: string) => {
        return apiRequest<{ token: string }>('/api/v1/admin-dashboard/login', {
            method: 'POST',
            body: JSON.stringify({ password }),
        });
    },

    getStats: async (token: string) => {
        return apiRequest<AdminDashboardStats>(
            '/api/v1/admin-dashboard/stats',
            {
                method: 'GET',
                token,
            },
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
