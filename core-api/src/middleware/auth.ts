import { Response, NextFunction } from 'express';
import { verifyToken } from '@clerk/backend';
import { PrismaClient } from '@prisma/client';
import { config } from '@/config/env';
import { UnauthorizedError } from '@/utils/errors';
import { ServiceAuthRequest, AuthContext, PermissionMap } from '@/types';
import { logger } from '@/utils/logger';

const prisma = new PrismaClient();

/**
 * Authentication middleware that handles two authentication scenarios:
 * 1. User JWT authentication via Clerk (for frontend requests)
 * 2. Service secret bearer token (for internal service-to-service requests)
 */
export async function authMiddleware(
    req: ServiceAuthRequest,
    _res: Response,
    next: NextFunction,
): Promise<void> {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader) {
            throw new UnauthorizedError('No authorization header provided');
        }

        if (!authHeader.startsWith('Bearer ')) {
            throw new UnauthorizedError(
                'Invalid authorization header format. Expected: Bearer <token>',
            );
        }

        const token = authHeader.substring(7); // Remove 'Bearer ' prefix

        if (!token) {
            throw new UnauthorizedError('No token provided');
        }

        // Check if this is a service-to-service authentication
        if (token === config.auth.serviceSecret) {
            logger.debug('Service-to-service authentication successful');
            req.isServiceAuth = true;
            next();

            return;
        }

        // Otherwise, attempt Clerk JWT validation for user authentication
        try {
            const sessionToken = await verifyToken(token, {
                secretKey: config.auth.clerkSecretKey,
            });

            // Extract user information from Clerk token
            // Clerk JWT payload structure: { sub: userId, email: email, ... }
            const clerkUserId =
                sessionToken.sub || (sessionToken as any).userId;
            const email =
                (sessionToken as any).email ||
                (sessionToken as any).primaryEmailAddress;

            if (!clerkUserId) {
                throw new UnauthorizedError('Invalid token: missing user ID');
            }

            // Attach user information to request
            req.user = {
                id: clerkUserId, // Using Clerk user ID as the identifier
                email: email || '',
                role: 'user', // Default role, can be enhanced later
            };

            // Store Clerk user ID for database lookups
            req.clerkUserId = clerkUserId;

            logger.debug('User Clerk JWT authentication successful', {
                clerkUserId,
                email,
            });

            next();
        }
        catch (clerkError: any) {
            logger.error('Clerk token verification failed', {
                error: clerkError.message || clerkError,
            });
            throw new UnauthorizedError('Invalid or expired token');
        }
    }
    catch (error) {
        // If it's already an UnauthorizedError, pass it through
        if (error instanceof UnauthorizedError) {
            next(error);
        }
        else {
            // Wrap any other errors as UnauthorizedError
            next(new UnauthorizedError('Authentication failed'));
        }
    }
}

/**
 * Middleware to require user authentication only (rejects service tokens)
 * Use this when an endpoint should only be accessible by authenticated users
 */
export async function requireUserAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): Promise<void> {
    await authMiddleware(req, res, (error) => {
        if (error) {
            next(error);
            return;
        }

        // Reject service authentication
        if (req.isServiceAuth) {
            next(
                new UnauthorizedError(
                    'This endpoint requires user authentication',
                ),
            );
            return;
        }

        // Require user authentication
        if (!req.user) {
            next(new UnauthorizedError('User authentication required'));
            return;
        }

        next();
    });
}

/**
 * Middleware to require service authentication only (rejects user tokens)
 * Use this when an endpoint should only be accessible by internal services
 */
export function requireServiceAuth(
    req: ServiceAuthRequest,
    res: Response,
    next: NextFunction,
): void {
    authMiddleware(req, res, (error) => {
        if (error) {
            next(error);
            return;
        }

        // TODO: Does this actually verify

        if (!req.isServiceAuth) {
            next(
                new UnauthorizedError(
                    'This endpoint requires service authentication',
                ),
            );
            return;
        }

        next();
    });
}

/**
 * Middleware to load auth context with all user permissions
 * Should be called after requireUserAuth
 * Loads all permissions for the authenticated user into req.authContext
 */
export async function loadAuthContext(
    req: ServiceAuthRequest,
    _res: Response,
    next: NextFunction,
): Promise<void> {
    try {
        // Skip if service auth (services have all permissions)
        if (req.isServiceAuth) {
            next();
            return;
        }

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

        // Fetch all role assignments with their permissions
        const roleAssignments = await prisma.roleAssignment.findMany({
            where: {
                userId: user.id,
            },
            include: {
                role: {
                    include: {
                        permissions: {
                            select: {
                                key: true,
                            },
                        },
                    },
                },
            },
        });

        // Build permission map
        const permissionMap: PermissionMap = {
            organizations: {},
            projects: {},
        };

        for (const assignment of roleAssignments) {
            const permissionKeys = assignment.role.permissions.map(
                (p: { key: string }) => p.key,
            );

            if (assignment.organizationId) {
                // Organization-level permission
                if (!permissionMap.organizations[assignment.organizationId]) {
                    permissionMap.organizations[assignment.organizationId] = [];
                }
                permissionMap.organizations[assignment.organizationId].push(
                    ...permissionKeys,
                );
            }

            if (assignment.projectId) {
                // Project-level permission
                if (!permissionMap.projects[assignment.projectId]) {
                    permissionMap.projects[assignment.projectId] = [];
                }
                permissionMap.projects[assignment.projectId].push(
                    ...permissionKeys,
                );
            }
        }

        // Fetch all projects from organizations the user belongs to for permission cascading
        const organizationIds = Object.keys(permissionMap.organizations);
        const projectToOrganization: Record<string, string> = {};

        if (organizationIds.length > 0) {
            const projects = await prisma.project.findMany({
                where: {
                    organizationId: {
                        in: organizationIds,
                    },
                },
                select: {
                    id: true,
                    organizationId: true,
                },
            });

            for (const project of projects) {
                projectToOrganization[project.id] = project.organizationId;
            }
        }

        // Create and attach auth context to request
        const authContext: AuthContext = {
            userId: user.id,
            clerkUserId: req.clerkUserId,
            permissions: permissionMap,
            projectToOrganization,
        };

        req.authContext = authContext;

        logger.debug('Auth context loaded', {
            userId: user.id,
            organizationCount: Object.keys(permissionMap.organizations).length,
            projectCount: Object.keys(permissionMap.projects).length,
        });

        next();
    }
    catch (error) {
        if (error instanceof UnauthorizedError) {
            next(error);
        }
        else {
            logger.error('Error loading auth context', {
                error: error instanceof Error ? error.message : error,
            });
            next(new UnauthorizedError('Failed to load auth context'));
        }
    }
}
