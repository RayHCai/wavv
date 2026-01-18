import { Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import { ServiceAuthRequest } from '@/types';
import { ForbiddenError, UnauthorizedError } from '@/utils/errors';
import { logger } from '@/utils/logger';

const prisma = new PrismaClient();

/**
 * Permission checking middleware factory
 * Creates middleware that checks if a user has a specific permission
 *
 * @param permissionKey - The permission key to check (e.g., 'tasks.update', 'projects.update')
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
            // Ensure user is authenticated
            if (!req.user || !req.clerkUserId) {
                throw new UnauthorizedError('Authentication required');
            }

            // Get the user from database
            const user = await prisma.user.findUnique({
                where: { clerkId: req.clerkUserId },
                select: { id: true },
            });

            if (!user) {
                throw new UnauthorizedError('User not found');
            }

            // If service auth, bypass permission checks
            if (req.isServiceAuth) {
                next();
                return;
            }

            // Build the query to find role assignments with the required permission
            const whereClause: any = {
                userId: user.id,
                role: {
                    permissions: {
                        some: {
                            key: permissionKey,
                        },
                    },
                },
            };

            // Add resource-specific filtering if specified
            if (options?.resourceType && options?.resourceIdParam) {
                const resourceId = req.params[options.resourceIdParam];

                if (!resourceId) {
                    logger.warn('Resource ID parameter not found in request', {
                        expectedParam: options.resourceIdParam,
                        availableParams: Object.keys(req.params),
                    });
                }

                if (options.resourceType === 'project' && resourceId) {
                    whereClause.OR = [
                        { projectId: resourceId },
                        // Also check organization-level permissions
                        {
                            organizationId: {
                                not: null,
                            },
                            project: {
                                workspace: {
                                    projects: {
                                        some: {
                                            id: resourceId,
                                        },
                                    },
                                },
                            },
                        },
                    ];
                }
                else if (
                    options.resourceType === 'organization' &&
                    resourceId
                ) {
                    whereClause.organizationId = resourceId;
                }
            }

            // Check if user has a role assignment with the required permission
            const roleAssignment = await prisma.roleAssignment.findFirst({
                where: whereClause,
                include: {
                    role: {
                        include: {
                            permissions: true,
                        },
                    },
                },
            });

            if (!roleAssignment) {
                logger.warn('Permission denied', {
                    userId: user.id,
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
                userId: user.id,
                permissionKey,
                roleId: roleAssignment.roleId,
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
 * @param userId - The database user ID
 * @param permissionKey - The permission key to check
 * @param options - Optional resource filtering
 * @returns Promise<boolean> - True if user has the permission
 */
export async function hasPermission(
    userId: string,
    permissionKey: string,
    options?: {
        projectId?: string;
        organizationId?: string;
    },
): Promise<boolean> {
    try {
        const whereClause: any = {
            userId,
            role: {
                permissions: {
                    some: {
                        key: permissionKey,
                    },
                },
            },
        };

        if (options?.projectId) {
            whereClause.OR = [
                { projectId: options.projectId },
                { organizationId: { not: null } },
            ];
        }
        else if (options?.organizationId) {
            whereClause.organizationId = options.organizationId;
        }

        const roleAssignment = await prisma.roleAssignment.findFirst({
            where: whereClause,
        });

        return !!roleAssignment;
    }
    catch (error) {
        logger.error('Error checking user permission', {
            userId,
            permissionKey,
            error: error instanceof Error ? error.message : error,
        });
        return false;
    }
}
