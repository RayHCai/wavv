import { Request } from 'express';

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
    authContext?: AuthContext;
}

/**
 * AuthContext contains pre-loaded permissions and user data
 * Populated by loadAuthContext middleware to avoid repeated DB queries
 */
export interface AuthContext {
    userId: string; // Database user ID
    clerkUserId: string; // Clerk user ID
    permissions: PermissionMap;
    projectToOrganization: Record<string, string>; // Maps projectId -> organizationId for permission cascading
}

/**
 * Permission mapping structure
 * Maps resource IDs to their permission keys
 */
export interface PermissionMap {
    // Organization-level permissions: organizationId -> permission keys
    organizations: Record<string, string[]>;
    // Project-level permissions: projectId -> permission keys
    projects: Record<string, string[]>;
}

export enum ErrorCode {
    VALIDATION_ERROR = 'VALIDATION_ERROR',
    NOT_FOUND = 'NOT_FOUND',
    UNAUTHORIZED = 'UNAUTHORIZED',
    FORBIDDEN = 'FORBIDDEN',
    INTERNAL_ERROR = 'INTERNAL_ERROR',
    BAD_REQUEST = 'BAD_REQUEST',
}
