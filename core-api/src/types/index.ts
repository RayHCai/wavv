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
    isAdminDashboard?: boolean;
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
 * 1. Org admin → full access
 * 2. Direct ProjectMembership → access based on role
 * 2.5. WorkspaceMembership → implicit project access for projects in that workspace
 * 3. Org MEMBER → guest-level access (all org members can view all projects)
 * 4. Otherwise → denied
 */
export interface AuthContext {
    userId: string; // Database user ID
    clerkUserId: string; // Clerk user ID
    organizationId: string; // User's organization
    organizationRole: OrganizationRole; // ADMIN or MEMBER

    // Project memberships: projectId -> MembershipRole
    projectMemberships: Record<string, MembershipRole>;

    // Workspace memberships: workspaceId -> MembershipRole
    workspaceMemberships: Record<string, MembershipRole>;

    // Implicit project access via workspace membership: projectId -> MembershipRole
    workspaceProjectAccess: Record<string, MembershipRole>;
}

export interface ActorContext {
    userId?: string;
    actorLabel?: string;
    organizationId: string;
}

export const WAVV_ACTOR_LABEL = 'WAVV';

export function wavvActor(organizationId: string): ActorContext {
    return { actorLabel: WAVV_ACTOR_LABEL, organizationId };
}

export enum ErrorCode {
    VALIDATION_ERROR = 'VALIDATION_ERROR',
    NOT_FOUND = 'NOT_FOUND',
    UNAUTHORIZED = 'UNAUTHORIZED',
    FORBIDDEN = 'FORBIDDEN',
    INTERNAL_ERROR = 'INTERNAL_ERROR',
    BAD_REQUEST = 'BAD_REQUEST',
    CONFLICT = 'CONFLICT',
}
