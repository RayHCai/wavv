import { parseSSEStream } from '../sse-parser';

// Use relative URLs so Next.js rewrites can proxy to backend
export const API_BASE_URL =
    typeof window !== 'undefined'
        ? ''
        : process.env.NEXT_PUBLIC_API_BASE_URL || '';

// Direct URL for SSE streaming — bypasses the Next.js rewrite proxy which
// buffers responses and prevents real-time event delivery.
export const SSE_API_URL = process.env.NEXT_PUBLIC_API_BASE_URL || '';

// ─── Shared TypeScript Types ─────────────────────────────────────────────────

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
    owner?: {
        id: string;
        firstName?: string;
        lastName?: string;
        email: string;
    };
    createdAt: string;
    updatedAt: string;
    workspaceProjects?: WorkspaceProject[];
    progress?: number;
}

// ─── Sidebar Types ──────────────────────────────────────────────────────────

export interface SidebarProject {
    order: number;
    workspaceProjectId: string;
    project: Project & { createdBy?: User };
    isShared: boolean;
}

export interface SidebarWorkspace {
    id: string;
    name: string;
    description?: string;
    createdAt: string;
    updatedAt: string;
    projects: SidebarProject[];
}

export interface SidebarProjectItem {
    type: 'project';
    order: number;
    workspaceProjectId: string;
    project: Project & { createdBy?: User };
    isShared: boolean;
}

export interface SidebarWorkspaceItem {
    type: 'workspace';
    order: number;
    workspace: SidebarWorkspace;
}

export type SidebarItem = SidebarProjectItem | SidebarWorkspaceItem;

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

/** Returns the URL segment for a workspace — always uses the real workspace ID */
export function workspaceUrlSegment(workspace: Pick<Workspace, 'id'>): string {
    return workspace.id;
}

/** Get a display name for a workspace owner, e.g. "John Smith" or falls back to email */
export function getOwnerDisplayName(owner: {
    firstName?: string;
    lastName?: string;
    email: string;
}): string {
    const name = [owner.firstName, owner.lastName].filter(Boolean).join(' ');
    return name || owner.email;
}

export type DocumentSource =
    | 'SHAREPOINT'
    | 'TAX_LIBRARY'
    | 'USER_UPLOAD'
    | 'WAVV'
    | 'AGENT';

export interface Document {
    id: string;
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    status: string;
    source: DocumentSource;
}

export type ApprovalStatus = 'IN_PREPARATION' | 'IN_REVIEW' | 'COMPLETED';

export type ApprovalRole = 'NONE' | 'PREPARER' | 'REVIEWER_1' | 'REVIEWER_2';

export type DataType =
    | 'STRING'
    | 'NUMBER'
    | 'TASK'
    | 'USER'
    | 'DATE'
    | 'DOCUMENT'
    | 'CUSTOM';

export interface ApprovalChainEntry {
    role: 'PREPARER' | 'REVIEWER';
    customFieldId: string;
    stepOrder: number;
    user: (User & { clerkId?: string }) | null;
}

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

export interface OrganizationMember {
    id: string;
    email: string;
    firstName?: string;
    lastName?: string;
    organizationRole: OrganizationRole;
    guestExpiresAt?: string | null;
    createdAt: string;
    updatedAt?: string;
}

export interface PaginatedMembersResponse {
    items: OrganizationMember[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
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

export interface PaginationMeta {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
}

export interface ApiResponse<T = unknown> {
    success: boolean;
    data?: T;
    error?: {
        message: string;
        code?: string;
        details?: unknown;
    };
    meta?: {
        timestamp: string;
        path: string;
        method: string;
    } & Partial<PaginationMeta>;
}

export async function apiRequest<T = unknown>(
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
        if (response.status === 429) {
            throw new Error(
                'Too many requests. Please wait a moment and try again.',
            );
        }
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
        console.warn('API Error Response:', {
            status: response.status,
            statusText: response.statusText,
            data,
            endpoint,
            dataKeys: data ? Object.keys(data) : 'null/undefined',
            dataType: typeof data,
        });

        let errorMessage = 'An error occurred';

        if (data && typeof data === 'object') {
            if (
                data.error &&
                typeof data.error === 'object' &&
                data.error.message
            ) {
                errorMessage = data.error.message;
            } else if (data.error && typeof data.error === 'string') {
                errorMessage = data.error;
            } else if (data.message && typeof data.message === 'string') {
                errorMessage = data.message;
            } else {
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

/** Build a query string from a parameter object, omitting empty values. */
export function buildQs(
    params: Record<string, string | number | boolean | undefined>,
): string {
    const sp = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) {
        if (val !== undefined && val !== '') sp.set(key, String(val));
    }
    const qs = sp.toString();
    return qs ? `?${qs}` : '';
}

export { parseSSEStream };
