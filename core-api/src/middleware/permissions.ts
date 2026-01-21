import { Response, NextFunction } from 'express';
import { ServiceAuthRequest } from '@/types';
import { ForbiddenError, UnauthorizedError } from '@/utils/errors';
import { logger } from '@/utils/logger';

/**
 * Permission checking middleware factory
 * Creates middleware that checks if a user has a specific permission using AuthContext
 *
 * @param permissionKey - The permission key to check (e.g., 'TASK_VIEW', 'PROJECT_EDIT')
 * @param options - Optional configuration for permission checking
 * @returns Express middleware function
 */
export function requirePermission(
    permissionKey: string,
    options?: {
        resourceIdParam?: string; // Name of the route param that contains the resource ID (e.g., 'projectId', 'id')
        resourceType?: 'project' | 'organization'; // Type of resource to check permissions for
    },
) {
    return async (
        req: ServiceAuthRequest,
        _res: Response,
        next: NextFunction,
    ): Promise<void> => {
        try {
            // If service auth, bypass permission checks
            if (req.isServiceAuth) {
                next();
                return;
            }

            // Ensure auth context is loaded
            if (!req.authContext) {
                throw new UnauthorizedError(
                    'Auth context not loaded. Ensure loadAuthContext middleware is applied.',
                );
            }

            const { authContext } = req;
            let hasPermission = false;

            // Check if resource-specific permission check is needed
            if (options?.resourceType && options?.resourceIdParam) {
                const resourceId = req.params[options.resourceIdParam];

                if (!resourceId) {
                    logger.warn('Resource ID parameter not found in request', {
                        expectedParam: options.resourceIdParam,
                        availableParams: Object.keys(req.params),
                    });
                    throw new ForbiddenError(
                        'Resource ID not found in request parameters',
                    );
                }

                if (options.resourceType === 'project') {
                    // Check project-level permissions
                    const projectPermissions =
                        authContext.permissions.projects[resourceId];
                    if (
                        projectPermissions &&
                        projectPermissions.includes(permissionKey)
                    ) {
                        hasPermission = true;
                    }

                    // Check organization-level permissions for this project (permission cascading)
                    if (!hasPermission) {
                        const organizationId =
                            authContext.projectToOrganization[resourceId];
                        if (organizationId) {
                            const orgPermissions =
                                authContext.permissions.organizations[
                                    organizationId
                                ];
                            if (
                                orgPermissions &&
                                orgPermissions.includes(permissionKey)
                            ) {
                                hasPermission = true;
                                logger.debug(
                                    'Permission granted via organization-level cascading',
                                    {
                                        userId: authContext.userId,
                                        permissionKey,
                                        projectId: resourceId,
                                        organizationId,
                                    },
                                );
                            }
                        }
                    }
                }
                else if (options.resourceType === 'organization') {
                    // Check organization-level permissions
                    const orgPermissions =
                        authContext.permissions.organizations[resourceId];
                    if (
                        orgPermissions &&
                        orgPermissions.includes(permissionKey)
                    ) {
                        hasPermission = true;
                    }
                }
            }
            else {
                // Global permission check - check if user has this permission anywhere
                hasPermission =
                    Object.values(authContext.permissions.projects).some(
                        (perms) => perms.includes(permissionKey),
                    ) ||
                    Object.values(authContext.permissions.organizations).some(
                        (perms) => perms.includes(permissionKey),
                    );
            }

            if (!hasPermission) {
                logger.warn('Permission denied', {
                    userId: authContext.userId,
                    permissionKey,
                    resourceType: options?.resourceType,
                    resourceId: options?.resourceIdParam
                        ? req.params[options.resourceIdParam]
                        : undefined,
                });
                throw new ForbiddenError(
                    `You do not have permission to perform this action. Required permission: ${permissionKey}`,
                );
            }

            logger.debug('Permission check passed', {
                userId: authContext.userId,
                permissionKey,
                resourceType: options?.resourceType,
                resourceId: options?.resourceIdParam
                    ? req.params[options.resourceIdParam]
                    : undefined,
            });

            next();
        }
        catch (error) {
            // Pass errors to error handler
            if (
                error instanceof UnauthorizedError ||
                error instanceof ForbiddenError
            ) {
                next(error);
            }
            else {
                logger.error('Error checking permissions', {
                    error: error instanceof Error ? error.message : error,
                });
                next(new ForbiddenError('Permission check failed'));
            }
        }
    };
}

/**
 * Checks if a user has a specific permission without throwing an error
 * Useful for conditional logic in controllers
 *
 * @param authContext - The auth context from the request
 * @param permissionKey - The permission key to check
 * @param options - Optional resource filtering
 * @returns boolean - True if user has the permission
 */
export function hasPermission(
    authContext: ServiceAuthRequest['authContext'],
    permissionKey: string,
    options?: {
        projectId?: string;
        organizationId?: string;
    },
): boolean {
    try {
        if (!authContext) {
            logger.error('Auth context not provided to hasPermission');
            return false;
        }

        // Check specific resource permissions
        if (options?.projectId) {
            const projectPermissions =
                authContext.permissions.projects[options.projectId];
            if (
                projectPermissions &&
                projectPermissions.includes(permissionKey)
            ) {
                return true;
            }

            // Check organization-level permissions for this project (permission cascading)
            const organizationId =
                authContext.projectToOrganization?.[options.projectId];
            if (organizationId) {
                const orgPermissions =
                    authContext.permissions.organizations[organizationId];
                if (orgPermissions && orgPermissions.includes(permissionKey)) {
                    return true;
                }
            }
        }

        if (options?.organizationId) {
            const orgPermissions =
                authContext.permissions.organizations[options.organizationId];
            if (orgPermissions && orgPermissions.includes(permissionKey)) {
                return true;
            }
        }

        // If no specific resource is specified, check if user has the permission anywhere
        if (!options?.projectId && !options?.organizationId) {
            return (
                Object.values(authContext.permissions.projects).some((perms) =>
                    perms.includes(permissionKey),
                ) ||
                Object.values(authContext.permissions.organizations).some(
                    (perms) => perms.includes(permissionKey),
                )
            );
        }

        return false;
    }
    catch (error) {
        logger.error('Error checking user permission', {
            userId: authContext?.userId,
            permissionKey,
            error: error instanceof Error ? error.message : error,
        });
        return false;
    }
}
