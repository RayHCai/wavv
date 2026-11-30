import {
    apiRequest,
    buildQs,
    type User,
    type MeResponse,
    type Organization,
    type OrganizationDetails,
    type OrganizationRole,
    type OrganizationMember,
    type PaginatedMembersResponse,
    type AccessLink,
    type AccessLinkListItem,
} from './core';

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

    getMembersPaginated: async (
        token: string,
        organizationId: string,
        params: {
            page?: number;
            limit?: number;
            search?: string;
            role?: string;
        } = {},
    ) => {
        const qs = buildQs({
            page: params.page ?? 1,
            limit: params.limit,
            search: params.search,
            role: params.role,
        });
        return apiRequest<PaginatedMembersResponse>(
            `/api/v1/organizations/${organizationId}/members${qs}`,
            { method: 'GET', token },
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

// Access Link API functions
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

// Branding API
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

// Guest Request types and API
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
