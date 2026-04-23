import { Response, NextFunction } from 'express';
import { ServiceAuthRequest, AuthContext, AccessLevel } from '@/types';
import {
    ForbiddenError,
    UnauthorizedError,
    NotFoundError,
} from '@/utils/errors';
import { logger } from '@/utils/logger';
import { prisma } from '@/lib/prisma';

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
 * 2.5. WorkspaceMembership → implicit project access for projects in that workspace
 * 3. Org MEMBER → guest access (all org members can view all projects)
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

    // 2.5. Workspace membership grants implicit project access
    const wsRole = authContext.workspaceProjectAccess?.[projectId];
    if (wsRole === 'OWNER') return 'full';
    if (wsRole === 'MEMBER') return 'member';
    if (wsRole === 'GUEST') return 'guest';

    // 3. Org members get guest-level access to all projects
    if (authContext.organizationRole === 'MEMBER') return 'guest';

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
                // Verify CUID belongs to the user's org
                const project = await prisma.project.findUnique({
                    where: { id: param },
                    select: { id: true, organizationId: true },
                });
                if (
                    !project ||
                    project.organizationId !== req.authContext.organizationId
                ) {
                    next(new NotFoundError('Project not found'));
                    return;
                }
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
                    select: { id: true, organizationId: true },
                }));

            if (
                !project ||
                ('organizationId' in project &&
                    project.organizationId !== req.authContext.organizationId)
            ) {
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
