import { Response, NextFunction } from 'express';
import { ServiceAuthRequest, AuthContext, AccessLevel } from '@/types';
import { ForbiddenError, UnauthorizedError } from '@/utils/errors';
import { logger } from '@/utils/logger';

const ACCESS_HIERARCHY: AccessLevel[] = ['none', 'guest', 'member', 'full'];

function meetsMinLevel(actual: AccessLevel, required: AccessLevel): boolean {
    return (
        ACCESS_HIERARCHY.indexOf(actual) >= ACCESS_HIERARCHY.indexOf(required)
    );
}

/**
 * Determine a user's access level for a specific project using the waterfall:
 * 1. Org admin → full access
 * 2. Direct ProjectMembership (OWNER → full, MEMBER → member, GUEST → guest)
 * 3. WorkspaceMembership for the project's workspace (OWNER → full, MEMBER → member, GUEST → guest)
 * 4. Otherwise → none
 */
export function getProjectAccess(
    authContext: AuthContext,
    projectId: string,
): AccessLevel {
    // 1. Org admin → full access
    if (authContext.organizationRole === 'ADMIN') return 'full';

    // 2. Direct project membership
    const projectRole = authContext.projectMemberships[projectId];
    if (projectRole === 'OWNER') return 'full';
    if (projectRole === 'MEMBER') return 'member';
    if (projectRole === 'GUEST') return 'guest';

    // 3. Workspace membership cascades to workspace projects
    const workspaceId = authContext.projectToWorkspace[projectId];
    if (workspaceId) {
        const wsRole = authContext.workspaceMemberships[workspaceId];
        if (wsRole === 'OWNER') return 'full';
        if (wsRole === 'MEMBER') return 'member';
        if (wsRole === 'GUEST') return 'guest';
    }

    return 'none';
}

/**
 * Determine a user's access level for a specific workspace.
 * 1. Org admin → full access
 * 2. WorkspaceMembership (OWNER → full, MEMBER → member, GUEST → guest)
 * 3. Otherwise → none
 */
export function getWorkspaceAccess(
    authContext: AuthContext,
    workspaceId: string,
): AccessLevel {
    if (authContext.organizationRole === 'ADMIN') return 'full';

    const wsRole = authContext.workspaceMemberships[workspaceId];
    if (wsRole === 'OWNER') return 'full';
    if (wsRole === 'MEMBER') return 'member';
    if (wsRole === 'GUEST') return 'guest';

    return 'none';
}

/**
 * Check if user has at least the given access level for a project.
 */
export function hasProjectAccess(
    authContext: AuthContext | undefined,
    projectId: string,
    minLevel: AccessLevel = 'guest',
): boolean {
    if (!authContext) return false;
    return meetsMinLevel(getProjectAccess(authContext, projectId), minLevel);
}

/**
 * Check if user has at least the given access level for a workspace.
 */
export function hasWorkspaceAccess(
    authContext: AuthContext | undefined,
    workspaceId: string,
    minLevel: AccessLevel = 'guest',
): boolean {
    if (!authContext) return false;
    return meetsMinLevel(
        getWorkspaceAccess(authContext, workspaceId),
        minLevel,
    );
}

/**
 * Middleware: require minimum access level for a project.
 * Reads projectId from req.params[projectIdParam].
 */
export function requireProjectAccess(
    minLevel: AccessLevel,
    projectIdParam: string = 'projectId',
) {
    return async (
        req: ServiceAuthRequest,
        _res: Response,
        next: NextFunction,
    ): Promise<void> => {
        try {
            if (req.isServiceAuth) {
                next();
                return;
            }

            if (!req.authContext) {
                throw new UnauthorizedError(
                    'Auth context not loaded. Ensure loadAuthContext middleware is applied.',
                );
            }

            const projectId = req.params[projectIdParam];
            if (!projectId) {
                throw new ForbiddenError(
                    `Project ID parameter '${projectIdParam}' not found in request`,
                );
            }

            const access = getProjectAccess(req.authContext, projectId);

            if (!meetsMinLevel(access, minLevel)) {
                logger.warn('Project access denied', {
                    userId: req.authContext.userId,
                    projectId,
                    actual: access,
                    required: minLevel,
                });
                throw new ForbiddenError(
                    'You do not have permission to perform this action',
                );
            }

            logger.debug('Project access check passed', {
                userId: req.authContext.userId,
                projectId,
                access,
                required: minLevel,
            });

            next();
        }
        catch (error) {
            if (
                error instanceof UnauthorizedError ||
                error instanceof ForbiddenError
            ) {
                next(error);
            }
            else {
                logger.error('Error checking project access', {
                    error: error instanceof Error ? error.message : error,
                });
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}

/**
 * Middleware: require minimum access level for a workspace.
 * Reads workspaceId from req.params[workspaceIdParam].
 */
export function requireWorkspaceAccess(
    minLevel: AccessLevel,
    workspaceIdParam: string = 'workspaceId',
) {
    return async (
        req: ServiceAuthRequest,
        _res: Response,
        next: NextFunction,
    ): Promise<void> => {
        try {
            if (req.isServiceAuth) {
                next();
                return;
            }

            if (!req.authContext) {
                throw new UnauthorizedError(
                    'Auth context not loaded. Ensure loadAuthContext middleware is applied.',
                );
            }

            const workspaceId = req.params[workspaceIdParam];
            if (!workspaceId) {
                throw new ForbiddenError(
                    `Workspace ID parameter '${workspaceIdParam}' not found in request`,
                );
            }

            const access = getWorkspaceAccess(req.authContext, workspaceId);

            if (!meetsMinLevel(access, minLevel)) {
                logger.warn('Workspace access denied', {
                    userId: req.authContext.userId,
                    workspaceId,
                    actual: access,
                    required: minLevel,
                });
                throw new ForbiddenError(
                    'You do not have permission to perform this action',
                );
            }

            next();
        }
        catch (error) {
            if (
                error instanceof UnauthorizedError ||
                error instanceof ForbiddenError
            ) {
                next(error);
            }
            else {
                logger.error('Error checking workspace access', {
                    error: error instanceof Error ? error.message : error,
                });
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}

/**
 * Middleware: require the user to be an organization admin.
 */
export function requireOrgAdmin() {
    return async (
        req: ServiceAuthRequest,
        _res: Response,
        next: NextFunction,
    ): Promise<void> => {
        try {
            if (req.isServiceAuth) {
                next();
                return;
            }

            if (!req.authContext) {
                throw new UnauthorizedError(
                    'Auth context not loaded. Ensure loadAuthContext middleware is applied.',
                );
            }

            if (req.authContext.organizationRole !== 'ADMIN') {
                logger.warn('Org admin access denied', {
                    userId: req.authContext.userId,
                    organizationRole: req.authContext.organizationRole,
                });
                throw new ForbiddenError(
                    'This action requires organization admin access',
                );
            }

            next();
        }
        catch (error) {
            if (
                error instanceof UnauthorizedError ||
                error instanceof ForbiddenError
            ) {
                next(error);
            }
            else {
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}
