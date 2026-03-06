import { Request } from 'express';
import { OrganizationRole, MembershipRole, AgentTask } from '@prisma/client';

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

export interface PaginatedResponse<T> extends ApiResponse<T> {
    pagination: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
    };
}

export interface AuthRequest extends Request {
    user?: {
        id: string;
        email: string;
        role: string;
    };
    clerkUserId?: string; // Clerk user ID for database lookups
}

export interface ServiceAuthRequest extends AuthRequest {
    isServiceAuth?: boolean;
    isAgentAuth?: boolean;
    authContext?: AuthContext;
    agentTask?: AgentTask;
}

/**
 * Access level for permission waterfall checks
 */
export type AccessLevel = 'full' | 'member' | 'guest' | 'none';

/**
 * AuthContext contains pre-loaded user role and membership data.
 * Populated by loadAuthContext middleware to avoid repeated DB queries.
 *
 * Permission waterfall:
 * 1. Org admin → full access (except other users' personal workspace projects)
 * 2. WorkspaceMembership (OWNER/MEMBER) for project's workspace → access
 * 3. ProjectMembership (OWNER/MEMBER) directly → access
 * 4. WorkspaceMembership or ProjectMembership with GUEST → view-only
 * 5. Otherwise → denied
 */
export interface AuthContext {
    userId: string; // Database user ID
    clerkUserId: string; // Clerk user ID
    organizationId: string; // User's organization
    organizationRole: OrganizationRole; // ADMIN or MEMBER

    // Workspace memberships: workspaceId -> MembershipRole
    workspaceMemberships: Record<string, MembershipRole>;
    // Project memberships: projectId -> MembershipRole
    projectMemberships: Record<string, MembershipRole>;
    // Map projectId -> workspaceId (for cascading workspace access to projects)
    projectToWorkspace: Record<string, string | null>;
}

export interface ActorContext {
    userId: string;
    organizationId: string;
}

export enum ErrorCode {
    VALIDATION_ERROR = 'VALIDATION_ERROR',
    NOT_FOUND = 'NOT_FOUND',
    UNAUTHORIZED = 'UNAUTHORIZED',
    FORBIDDEN = 'FORBIDDEN',
    INTERNAL_ERROR = 'INTERNAL_ERROR',
    BAD_REQUEST = 'BAD_REQUEST',
}
