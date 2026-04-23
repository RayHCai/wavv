import { Response, NextFunction } from 'express';
import { verifyToken } from '@clerk/backend';
import { AgentTaskStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { config } from '@/config/env';
import { UnauthorizedError } from '@/utils/errors';
import { ServiceAuthRequest, AuthContext } from '@/types';
import { AgentTaskService } from '@/services/agent-task.service';
import { logger } from '@/utils/logger';

const ACTIVE_AGENT_STATUSES: AgentTaskStatus[] = [
    AgentTaskStatus.PENDING,
    AgentTaskStatus.IN_PROGRESS,
];

export type AuthType = 'user' | 'service' | 'agent';

/**
 * Core authentication middleware that resolves the caller's identity.
 *
 * Tries three strategies in order:
 * 1. Service secret — sets req.isServiceAuth
 * 2. Clerk JWT — sets req.user, req.clerkUserId
 * 3. Agent scoped token — sets req.agentTask, req.isAgentAuth
 *
 * If none match, passes an UnauthorizedError to next().
 */
export async function authenticate(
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

        const token = authHeader.substring(7);

        if (!token) {
            throw new UnauthorizedError('No token provided');
        }

        // 1. Service secret
        if (token === config.auth.coreApiServiceSecret) {
            logger.debug('Service-to-service authentication successful');
            req.isServiceAuth = true;
            next();
            return;
        }

        // 2. Clerk JWT (user auth)
        try {
            const sessionToken = await verifyToken(token, {
                secretKey: config.auth.clerkSecretKey,
            });

            const clerkUserId =
                sessionToken.sub || (sessionToken as any).userId;
            const email =
                (sessionToken as any).email ||
                (sessionToken as any).primaryEmailAddress;

            if (!clerkUserId) {
                throw new Error('Invalid token: missing user ID');
            }

            req.user = {
                id: clerkUserId,
                email: email || '',
                role: 'user',
            };
            req.clerkUserId = clerkUserId;

            logger.debug('User Clerk JWT authentication successful', {
                clerkUserId,
                email,
            });

            next();
            return;
        }
        catch (_clerkError) {
            // Clerk validation failed — fall through to agent token auth
        }

        // 3. Agent scoped token
        const agentTask = await AgentTaskService.findByScopedToken(token);

        if (!agentTask) {
            throw new UnauthorizedError('Invalid authentication token');
        }

        if (!ACTIVE_AGENT_STATUSES.includes(agentTask.status)) {
            throw new UnauthorizedError('Agent token is no longer active');
        }

        req.agentTask = agentTask;
        req.isAgentAuth = true;

        logger.debug('Agent token authentication successful', {
            agentTaskId: agentTask.id,
            organizationId: agentTask.organizationId,
        });

        next();
    }
    catch (error) {
        if (error instanceof UnauthorizedError) {
            next(error);
        }
        else {
            logger.error('Authentication error', {
                error: error instanceof Error ? error.message : error,
            });
            next(new UnauthorizedError('Authentication failed'));
        }
    }
}

/**
 * Guard factory that restricts access to specific auth types.
 * Must be used after `authenticate`.
 *
 * @example
 * router.get('/users', authenticate, requireAuth('user'), handler);
 * router.post('/jobs', authenticate, requireAuth('service'), handler);
 * router.get('/docs', authenticate, requireAuth('user', 'agent'), handler);
 */
export function requireAuth(...allowed: AuthType[]) {
    return (
        req: ServiceAuthRequest,
        _res: Response,
        next: NextFunction,
    ): void => {
        if (
            allowed.includes('user') &&
            req.user &&
            !req.isServiceAuth &&
            !req.isAgentAuth
        ) {
            next();
            return;
        }

        if (allowed.includes('service') && req.isServiceAuth) {
            next();
            return;
        }

        if (allowed.includes('agent') && req.isAgentAuth) {
            next();
            return;
        }

        next(
            new UnauthorizedError(
                `This endpoint requires ${allowed.join(' or ')} authentication`,
            ),
        );
    };
}

/**
 * Middleware to load auth context with user's organization role and memberships.
 * Should be called after authenticate.
 *
 * Builds an AuthContext containing:
 * - organizationId and organizationRole (from User record)
 * - projectMemberships map (projectId -> MembershipRole)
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

        // Determine user identity source
        let user: {
            id: string;
            clerkId: string;
            organizationId: string;
            organizationRole: any;
            guestExpiresAt: Date | null;
        } | null = null;

        if (req.isAgentAuth && req.agentTask) {
            // For agent auth, load the agent task creator's context
            user = await prisma.user.findUnique({
                where: { id: req.agentTask.createdById, deletedAt: null },
                select: {
                    id: true,
                    clerkId: true,
                    organizationId: true,
                    organizationRole: true,
                    guestExpiresAt: true,
                },
            });

            if (!user) {
                throw new UnauthorizedError('Agent task creator not found');
            }
        }
        else {
            // Regular user auth
            if (!req.user || !req.clerkUserId) {
                throw new UnauthorizedError('Authentication required');
            }

            user = await prisma.user.findUnique({
                where: { clerkId: req.clerkUserId, deletedAt: null },
                select: {
                    id: true,
                    clerkId: true,
                    organizationId: true,
                    organizationRole: true,
                    guestExpiresAt: true,
                },
            });

            if (!user) {
                // User exists in Clerk but not in DB — pre-onboarding state
                throw new UnauthorizedError(
                    'User record not found. Please complete onboarding.',
                );
            }
        }

        // Check guest expiry
        if (
            user.organizationRole === 'GUEST' &&
            user.guestExpiresAt &&
            user.guestExpiresAt < new Date()
        ) {
            throw new UnauthorizedError('Guest access has expired');
        }

        // Fetch project memberships
        const projectMemberships = await prisma.projectMembership.findMany({
            where: { userId: user.id },
            select: { projectId: true, role: true },
        });

        const projectMembershipMap: Record<
            string,
            (typeof projectMemberships)[number]['role']
        > = {};
        for (const pm of projectMemberships) {
            projectMembershipMap[pm.projectId] = pm.role;
        }

        // Fetch workspace memberships
        const workspaceMemberships = await prisma.workspaceMembership.findMany({
            where: { userId: user.id },
            select: { workspaceId: true, role: true },
        });

        const workspaceMembershipMap: Record<
            string,
            (typeof workspaceMemberships)[number]['role']
        > = {};
        for (const wm of workspaceMemberships) {
            workspaceMembershipMap[wm.workspaceId] = wm.role;
        }

        // Pre-compute implicit project access via workspace membership
        const workspaceProjectAccessMap: Record<
            string,
            (typeof workspaceMemberships)[number]['role']
        > = {};
        const wsIds = Object.keys(workspaceMembershipMap);
        if (wsIds.length > 0) {
            const wsProjects = await prisma.workspaceProject.findMany({
                where: { workspaceId: { in: wsIds } },
                select: { workspaceId: true, projectId: true },
            });
            const roleHierarchy = { OWNER: 3, MEMBER: 2, GUEST: 1 } as const;
            for (const wsp of wsProjects) {
                // Skip projects with direct membership (direct takes precedence)
                if (projectMembershipMap[wsp.projectId]) continue;
                const wsRole = workspaceMembershipMap[wsp.workspaceId];
                const existing = workspaceProjectAccessMap[wsp.projectId];
                if (
                    !existing ||
                    roleHierarchy[wsRole] > roleHierarchy[existing]
                ) {
                    workspaceProjectAccessMap[wsp.projectId] = wsRole;
                }
            }
        }

        const authContext: AuthContext = {
            userId: user.id,
            clerkUserId: user.clerkId,
            organizationId: user.organizationId,
            organizationRole: user.organizationRole,
            projectMemberships: projectMembershipMap,
            workspaceMemberships: workspaceMembershipMap,
            workspaceProjectAccess: workspaceProjectAccessMap,
        };

        req.authContext = authContext;

        logger.debug('Auth context loaded', {
            userId: user.id,
            organizationRole: user.organizationRole,
            projectCount: Object.keys(projectMembershipMap).length,
            workspaceCount: Object.keys(workspaceMembershipMap).length,
            isAgentAuth: !!req.isAgentAuth,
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
