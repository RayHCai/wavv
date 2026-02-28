import { Response, NextFunction } from 'express';
import { verifyToken } from '@clerk/backend';
import { MembershipRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { config } from '@/config/env';
import { UnauthorizedError } from '@/utils/errors';
import { ServiceAuthRequest, AuthContext } from '@/types';
import { logger } from '@/utils/logger';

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
        if (token === config.auth.coreApiServiceSecret) {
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
                id: clerkUserId,
                email: email || '',
                role: 'user',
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
        if (error instanceof UnauthorizedError) {
            next(error);
        }
        else {
            next(new UnauthorizedError('Authentication failed'));
        }
    }
}

/**
 * Middleware to require user authentication only (rejects service tokens)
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

        if (req.isServiceAuth) {
            next(
                new UnauthorizedError(
                    'This endpoint requires user authentication',
                ),
            );
            return;
        }

        if (!req.user) {
            next(new UnauthorizedError('User authentication required'));
            return;
        }

        next();
    });
}

/**
 * Middleware to require service authentication only (rejects user tokens)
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
 * Middleware to load auth context with user's organization role and memberships.
 * Should be called after requireUserAuth.
 *
 * Builds an AuthContext containing:
 * - organizationId and organizationRole (from User record)
 * - workspaceMemberships map (workspaceId -> MembershipRole)
 * - projectMemberships map (projectId -> MembershipRole)
 * - projectToWorkspace map (for cascading workspace access to projects)
 */
export async function loadAuthContext(
    req: ServiceAuthRequest,
    _res: Response,
    next: NextFunction,
): Promise<void> {
    try {
        // Skip if service auth (services have all access)
        if (req.isServiceAuth) {
            next();
            return;
        }

        if (!req.user || !req.clerkUserId) {
            throw new UnauthorizedError('Authentication required');
        }

        // Get the user with organization info
        const user = await prisma.user.findUnique({
            where: { clerkId: req.clerkUserId, deletedAt: null },
            select: {
                id: true,
                organizationId: true,
                organizationRole: true,
            },
        });

        if (!user) {
            // User exists in Clerk but not in DB — pre-onboarding state
            throw new UnauthorizedError(
                'User record not found. Please complete onboarding.',
            );
        }

        // Fetch workspace memberships
        const workspaceMemberships = await prisma.workspaceMembership.findMany({
            where: { userId: user.id },
            select: { workspaceId: true, role: true },
        });

        const workspaceMembershipMap: Record<string, MembershipRole> = {};
        for (const wm of workspaceMemberships) {
            workspaceMembershipMap[wm.workspaceId] = wm.role;
        }

        // Fetch project memberships
        const projectMemberships = await prisma.projectMembership.findMany({
            where: { userId: user.id },
            select: { projectId: true, role: true },
        });

        const projectMembershipMap: Record<string, MembershipRole> = {};
        for (const pm of projectMemberships) {
            projectMembershipMap[pm.projectId] = pm.role;
        }

        // Build projectId -> workspaceId map for workspace access cascading
        const projectToWorkspace: Record<string, string | null> = {};
        const projects = await prisma.project.findMany({
            where: { organizationId: user.organizationId },
            select: { id: true, workspaceId: true },
        });

        for (const project of projects) {
            projectToWorkspace[project.id] = project.workspaceId;
        }

        const authContext: AuthContext = {
            userId: user.id,
            clerkUserId: req.clerkUserId,
            organizationId: user.organizationId,
            organizationRole: user.organizationRole,
            workspaceMemberships: workspaceMembershipMap,
            projectMemberships: projectMembershipMap,
            projectToWorkspace,
        };

        req.authContext = authContext;

        logger.debug('Auth context loaded', {
            userId: user.id,
            organizationRole: user.organizationRole,
            workspaceCount: Object.keys(workspaceMembershipMap).length,
            projectCount: Object.keys(projectMembershipMap).length,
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
