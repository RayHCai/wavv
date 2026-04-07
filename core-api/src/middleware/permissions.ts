import { Response, NextFunction } from 'express';
import { ServiceAuthRequest, AuthContext, AccessLevel } from '@/types';
import {
    ForbiddenError,
    UnauthorizedError,
    NotFoundError,
} from '@/utils/errors';
import { logger } from '@/utils/logger';
import { prisma } from '@/lib/prisma';
import { config } from '@/config/env';
import {
    type OrgPermission,
    type ProjectPermission,
    orgRoleHasPermission,
    projectRoleHasPermission,
} from '@/lib/permissions-registry';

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
 * Middleware: resolve a workspace param that may be a slug instead of an ID.
 * Replaces req.params[paramName] with the real workspace ID before permission checks.
 */
export function resolveWorkspaceParam(paramName: string = 'id') {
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

            const param = req.params[paramName];
            if (!param || !req.authContext) {
                next();
                return;
            }

            // Reserved path: 'my-workspace' always resolves to the caller's personal workspace
            if (param === 'my-workspace') {
                const workspace = await prisma.workspace.findFirst({
                    where: {
                        isPersonal: true,
                        organizationId: req.authContext.organizationId,
                        memberships: {
                            some: { userId: req.authContext.userId },
                        },
                    },
                    select: { id: true },
                });

                if (!workspace) {
                    next(new NotFoundError('Personal workspace not found'));
                    return;
                }

                req.params[paramName] = workspace.id;
                next();
                return;
            }

            // If it looks like a cuid (starts with 'c', no hyphens, ~25 chars) skip lookup
            if (/^c[a-z0-9]{20,}$/.test(param)) {
                next();
                return;
            }

            const workspace =
                (await prisma.workspace.findFirst({
                    where: {
                        slug: param,
                        organizationId: req.authContext.organizationId,
                    },
                    select: { id: true },
                })) ??
                (await prisma.workspace.findUnique({
                    where: { id: param },
                    select: { id: true },
                }));

            if (!workspace) {
                next(new NotFoundError('Workspace not found'));
                return;
            }

            req.params[paramName] = workspace.id;
            next();
        }
        catch (error) {
            next(error);
        }
    };
}

/**
 * Middleware: resolve a project param that may be a slug instead of an ID.
 * Replaces req.params[paramName] with the real project ID before permission checks.
 */
export function resolveProjectParam(paramName: string = 'id') {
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

            const param = req.params[paramName];
            if (!param || !req.authContext) {
                next();
                return;
            }

            if (/^c[a-z0-9]{20,}$/.test(param)) {
                next();
                return;
            }

            const project =
                (await prisma.project.findFirst({
                    where: {
                        slug: param,
                        organizationId: req.authContext.organizationId,
                    },
                    select: { id: true },
                })) ??
                (await prisma.project.findUnique({
                    where: { id: param },
                    select: { id: true },
                }));

            if (!project) {
                next(new NotFoundError('Project not found'));
                return;
            }

            req.params[paramName] = project.id;
            next();
        }
        catch (error) {
            next(error);
        }
    };
}

/**
 * Middleware: resolve a task param that may be a slug instead of an ID.
 * Requires req.params[projectIdParam] to already be a resolved project ID.
 * Replaces req.params[taskIdParam] with the real task ID.
 */
export function resolveTaskParam(
    taskIdParam: string = 'id',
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

            const param = req.params[taskIdParam];
            const projectId = req.params[projectIdParam];
            if (!param || !projectId) {
                next();
                return;
            }

            if (/^c[a-z0-9]{20,}$/.test(param)) {
                next();
                return;
            }

            const task =
                (await prisma.task.findFirst({
                    where: { slug: param, projectId },
                    select: { id: true },
                })) ??
                (await prisma.task.findUnique({
                    where: { id: param },
                    select: { id: true },
                }));

            if (!task) {
                next(new NotFoundError('Task not found'));
                return;
            }

            req.params[taskIdParam] = task.id;
            next();
        }
        catch (error) {
            next(error);
        }
    };
}

/**
 * Middleware: require the user to be an organization member (ADMIN or MEMBER).
 * Blocks GUEST org role from performing the action.
 */
export function requireOrgMember() {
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

            if (req.authContext.organizationRole === 'GUEST') {
                logger.warn('Org member access denied (guest)', {
                    userId: req.authContext.userId,
                    organizationRole: req.authContext.organizationRole,
                });
                throw new ForbiddenError(
                    'Guest users cannot perform this action',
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

/**
 * Middleware: require the project to not be locked.
 * Blocks all write operations on locked projects.
 */
export function requireProjectNotLocked(projectIdParam: string = 'projectId') {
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

            const projectId = req.params[projectIdParam];
            if (!projectId) {
                next();
                return;
            }

            const project = await prisma.project.findUnique({
                where: { id: projectId },
                select: { isLocked: true },
            });

            if (project?.isLocked) {
                throw new ForbiddenError(
                    'This project is locked. Only the Project Manager can unlock it.',
                );
            }

            next();
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                next(error);
            }
            else {
                logger.error('Error checking project lock status', {
                    error: error instanceof Error ? error.message : error,
                });
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}

/**
 * Middleware: require the project to not be archived.
 * Blocks all write operations on archived projects.
 */
export function requireProjectNotArchived(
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

            const projectId = req.params[projectIdParam];
            if (!projectId) {
                next();
                return;
            }

            const project = await prisma.project.findUnique({
                where: { id: projectId },
                select: { isArchived: true },
            });

            if (project?.isArchived) {
                throw new ForbiddenError(
                    'This project is archived and cannot be modified.',
                );
            }

            next();
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                next(error);
            }
            else {
                logger.error('Error checking project archive status', {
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

/**
 * Middleware: require the user to be a super-admin.
 * Checks the user's `isSuperAdmin` flag in the database, with a fallback
 * to the SUPER_ADMIN_CLERK_IDS env var for backwards compatibility.
 * Must be placed after authenticate + loadAuthContext.
 */
export function requireSuperAdmin() {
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

            if (!req.authContext || !req.clerkUserId) {
                throw new UnauthorizedError(
                    'Auth context not loaded. Ensure loadAuthContext middleware is applied.',
                );
            }

            // Check the DB-level isSuperAdmin flag
            const user = await prisma.user.findUnique({
                where: { id: req.authContext.userId },
                select: { isSuperAdmin: true },
            });

            if (user?.isSuperAdmin) {
                next();
                return;
            }

            // Fallback: check env-var list of Clerk IDs
            const superAdminIds = config.admin.superAdminClerkIds;
            if (
                superAdminIds.length > 0 &&
                superAdminIds.includes(req.clerkUserId)
            ) {
                next();
                return;
            }

            logger.warn('Super admin access denied', {
                userId: req.authContext.userId,
                clerkUserId: req.clerkUserId,
            });
            throw new ForbiddenError('This action requires super-admin access');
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

/**
 * Middleware: require a specific organization permission.
 * Uses the permissions registry to check if the user's org role has the needed permission.
 */
export function requireOrgPermission(permission: OrgPermission) {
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

            if (
                !orgRoleHasPermission(
                    req.authContext.organizationRole,
                    permission,
                )
            ) {
                logger.warn('Org permission denied', {
                    userId: req.authContext.userId,
                    organizationRole: req.authContext.organizationRole,
                    requiredPermission: permission,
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
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}

/**
 * Middleware: require a specific project permission.
 * Resolves the user's project role (via membership or workspace cascade) and checks the registry.
 */
export function requireProjectPermission(
    permission: ProjectPermission,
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

            // Org admins get all project permissions
            if (req.authContext.organizationRole === 'ADMIN') {
                next();
                return;
            }

            // Resolve the user's effective project role
            let effectiveRole = req.authContext.projectMemberships[projectId];

            if (!effectiveRole) {
                const workspaceId =
                    req.authContext.projectToWorkspace[projectId];
                if (workspaceId) {
                    effectiveRole =
                        req.authContext.workspaceMemberships[workspaceId];
                }
            }

            if (
                !effectiveRole ||
                !projectRoleHasPermission(effectiveRole, permission)
            ) {
                logger.warn('Project permission denied', {
                    userId: req.authContext.userId,
                    projectId,
                    effectiveRole,
                    requiredPermission: permission,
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
                logger.error('Error checking project permission', {
                    error: error instanceof Error ? error.message : error,
                });
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}
