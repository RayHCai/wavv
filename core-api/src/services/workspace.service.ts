import { Prisma, MembershipRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { getFullName } from '@/utils/controller-helpers';
import { ActionService } from './action.service';
import { ActorContext } from '@/types';
import { MEMBERSHIP_USER_SELECT } from '@/utils/prisma-includes';
import { getNextOrderValue } from '@/utils/order-helpers';
import {
    recordCreateAction,
    recordUpdateAction,
    recordDeleteAction,
} from '@/utils/action-recording';

export type WorkspaceAccessType = 'owned' | 'member' | 'shell';

export interface CreateWorkspaceParams {
    name: string;
    description?: string;
    ownerId: string;
    organizationId: string;
    isPersonal?: boolean;
}

export interface UpdateWorkspaceParams {
    name?: string;
    description?: string;
    order?: number;
}

const OWNER_SELECT = {
    id: true,
    firstName: true,
    lastName: true,
    email: true,
};

const WORKSPACE_PROJECT_INCLUDE = {
    owner: { select: OWNER_SELECT },
    workspaceProjects: {
        include: {
            project: {
                include: {
                    memberships: {
                        include: {
                            user: {
                                select: MEMBERSHIP_USER_SELECT,
                            },
                        },
                    },
                },
            },
        },
        orderBy: { order: 'asc' as const },
    },
};

export class WorkspaceService {
    /**
     * Create a new workspace
     */
    static async createWorkspace(params: CreateWorkspaceParams) {
        try {
            const newOrder = await getNextOrderValue(prisma.workspace, {
                ownerId: params.ownerId,
            });

            const workspace = await prisma.$transaction(async (tx) => {
                const ws = await tx.workspace.create({
                    data: {
                        name: params.name,
                        description: params.description,
                        order: newOrder,
                        isPersonal: params.isPersonal ?? false,
                        organizationId: params.organizationId,
                        ownerId: params.ownerId,
                    },
                    include: WORKSPACE_PROJECT_INCLUDE,
                });

                // Record action
                await recordCreateAction({
                    entityType: 'WORKSPACE',
                    entityId: ws.id,
                    entity: {
                        name: params.name,
                        description: params.description,
                    },
                    fields: ['name', 'description'],
                    actor: {
                        userId: params.ownerId,
                        organizationId: params.organizationId,
                    },
                    tx,
                });

                return ws;
            });

            logger.info('Created new workspace', {
                workspaceId: workspace.id,
                ownerId: params.ownerId,
                name: params.name,
                order: newOrder,
                isPersonal: params.isPersonal ?? false,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error creating workspace', {
                error,
                ownerId: params.ownerId,
                name: params.name,
            });
            throw error;
        }
    }

    /**
     * Get workspace by ID
     */
    static async getWorkspaceById(workspaceId: string) {
        try {
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                include: WORKSPACE_PROJECT_INCLUDE,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error getting workspace by ID', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Update workspace
     */
    static async updateWorkspace(
        workspaceId: string,
        params: UpdateWorkspaceParams,
        actor?: ActorContext,
    ) {
        try {
            return await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const workspace = await tx.workspace.findUnique({
                        where: { id: workspaceId },
                        select: {
                            order: true,
                            ownerId: true,
                            name: true,
                            description: true,
                        },
                    });

                    if (!workspace) {
                        throw new Error('Workspace not found');
                    }

                    const currentOrder = workspace.order;
                    const newOrder =
                        params.order !== undefined
                            ? params.order
                            : currentOrder;

                    if (
                        params.order !== undefined &&
                        params.order !== currentOrder
                    ) {
                        if (newOrder < currentOrder) {
                            await tx.workspace.updateMany({
                                where: {
                                    ownerId: workspace.ownerId,
                                    order: { gte: newOrder, lt: currentOrder },
                                },
                                data: { order: { increment: 1 } },
                            });
                        }
                        else {
                            await tx.workspace.updateMany({
                                where: {
                                    ownerId: workspace.ownerId,
                                    order: { gt: currentOrder, lte: newOrder },
                                },
                                data: { order: { decrement: 1 } },
                            });
                        }
                    }

                    const updatedWorkspace = await tx.workspace.update({
                        where: { id: workspaceId },
                        data: {
                            name: params.name,
                            description: params.description,
                            order: newOrder,
                        },
                        include: WORKSPACE_PROJECT_INCLUDE,
                    });

                    // Record action
                    if (actor) {
                        await recordUpdateAction({
                            entityType: 'WORKSPACE',
                            entityId: workspaceId,
                            previousState: workspace,
                            updateParams: {
                                name: params.name,
                                description: params.description,
                            },
                            fields: ['name', 'description'],
                            actor,
                            tx,
                        });
                    }

                    logger.info('Updated workspace', { workspaceId, params });

                    return updatedWorkspace;
                },
            );
        }
        catch (error) {
            logger.error('Error updating workspace', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Get all workspaces visible to a user:
     * - owned: workspaces the user owns
     * - member: workspaces shared via WorkspaceMembership
     * - shell: workspaces containing projects shared via ProjectMembership
     *   (filtered to only show accessible projects)
     */
    static async getUserWorkspaces(userId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: { organizationId: true },
            });

            if (user?.organizationId) {
                // Ensure personal workspace exists
                const personalWorkspace = await prisma.workspace.findFirst({
                    where: {
                        isPersonal: true,
                        ownerId: userId,
                    },
                });

                if (!personalWorkspace) {
                    await this.createWorkspace({
                        name: 'My Workspace',
                        description: 'Personal workspace',
                        ownerId: userId,
                        organizationId: user.organizationId,
                        isPersonal: true,
                    });
                }
            }

            // 1. Owned workspaces
            const ownedWorkspaces = await prisma.workspace.findMany({
                where: { ownerId: userId },
                include: WORKSPACE_PROJECT_INCLUDE,
                orderBy: { order: 'asc' },
            });

            // 2. Member workspaces (via WorkspaceMembership, excluding owned)
            const memberWorkspaces = await prisma.workspace.findMany({
                where: {
                    memberships: { some: { userId } },
                    ownerId: { not: userId },
                },
                include: WORKSPACE_PROJECT_INCLUDE,
                orderBy: { order: 'asc' },
            });

            // 3. Shell workspaces: contain projects user has ProjectMembership for,
            //    but user is neither owner nor workspace member
            const excludeIds = [
                ...ownedWorkspaces.map((w) => w.id),
                ...memberWorkspaces.map((w) => w.id),
            ];

            const shellWorkspaces = await prisma.workspace.findMany({
                where: {
                    ...(excludeIds.length > 0
                        ? { id: { notIn: excludeIds } }
                        : {}),
                    workspaceProjects: {
                        some: {
                            project: {
                                memberships: { some: { userId } },
                            },
                        },
                    },
                },
                include: WORKSPACE_PROJECT_INCLUDE,
                orderBy: { name: 'asc' },
            });

            // Filter shell workspace projects to only accessible ones
            const userProjectMemberships =
                await prisma.projectMembership.findMany({
                    where: { userId },
                    select: { projectId: true },
                });
            const accessibleProjectIds = new Set(
                userProjectMemberships.map((pm) => pm.projectId),
            );

            const filteredShellWorkspaces = shellWorkspaces.map((ws) => ({
                ...ws,
                workspaceProjects: ws.workspaceProjects.filter((wp) =>
                    accessibleProjectIds.has(wp.projectId),
                ),
            }));

            // Combine with accessType tags
            const result = [
                ...ownedWorkspaces.map((ws) => ({
                    ...ws,
                    accessType: 'owned' as WorkspaceAccessType,
                })),
                ...memberWorkspaces.map((ws) => ({
                    ...ws,
                    accessType: 'member' as WorkspaceAccessType,
                })),
                ...filteredShellWorkspaces.map((ws) => ({
                    ...ws,
                    accessType: 'shell' as WorkspaceAccessType,
                })),
            ];

            logger.info('Retrieved user workspaces', {
                userId,
                owned: ownedWorkspaces.length,
                member: memberWorkspaces.length,
                shell: filteredShellWorkspaces.length,
            });

            return result;
        }
        catch (error) {
            logger.error('Error getting user workspaces', {
                error,
                userId,
            });
            throw error;
        }
    }

    /**
     * Check if user is the owner of the workspace
     */
    static async isUserOwner(
        workspaceId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { ownerId: true },
            });

            return workspace?.ownerId === userId;
        }
        catch (error) {
            logger.error('Error checking if user is owner', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Delete workspace (owner only, cannot delete personal workspace)
     */
    static async deleteWorkspace(workspaceId: string, actor?: ActorContext) {
        try {
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: {
                    name: true,
                    organizationId: true,
                    isPersonal: true,
                    ownerId: true,
                },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.isPersonal) {
                throw new Error('Cannot delete personal workspace');
            }

            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                // Record action before delete
                if (actor) {
                    await recordDeleteAction({
                        entityType: 'WORKSPACE',
                        entityId: workspaceId,
                        entity: workspace,
                        fields: ['name'],
                        actor,
                        tx,
                    });
                }

                // WorkspaceProject records cascade-delete with the workspace
                await tx.workspace.delete({
                    where: { id: workspaceId },
                });
            });

            logger.info('Deleted workspace', {
                workspaceId,
                workspaceName: workspace.name,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error deleting workspace', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Reorder workspace (scoped to owner's workspaces)
     */
    static async reorderWorkspace(workspaceId: string, newOrder: number) {
        try {
            return await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const workspace = await tx.workspace.findUnique({
                        where: { id: workspaceId },
                        select: { order: true, ownerId: true },
                    });

                    if (!workspace) {
                        throw new Error('Workspace not found');
                    }

                    const currentOrder = workspace.order;

                    if (currentOrder === newOrder) {
                        return await tx.workspace.findUnique({
                            where: { id: workspaceId },
                            include: WORKSPACE_PROJECT_INCLUDE,
                        });
                    }

                    if (newOrder < currentOrder) {
                        await tx.workspace.updateMany({
                            where: {
                                ownerId: workspace.ownerId,
                                order: { gte: newOrder, lt: currentOrder },
                            },
                            data: { order: { increment: 1 } },
                        });
                    }
                    else {
                        await tx.workspace.updateMany({
                            where: {
                                ownerId: workspace.ownerId,
                                order: { gt: currentOrder, lte: newOrder },
                            },
                            data: { order: { decrement: 1 } },
                        });
                    }

                    const updatedWorkspace = await tx.workspace.update({
                        where: { id: workspaceId },
                        data: { order: newOrder },
                        include: WORKSPACE_PROJECT_INCLUDE,
                    });

                    logger.info('Reordered workspace', {
                        workspaceId,
                        oldOrder: currentOrder,
                        newOrder,
                    });

                    return updatedWorkspace;
                },
            );
        }
        catch (error) {
            logger.error('Error reordering workspace', {
                error,
                workspaceId,
                newOrder,
            });
            throw error;
        }
    }

    /**
     * Add a project bookmark to a workspace
     */
    static async addProjectToWorkspace(
        workspaceId: string,
        projectId: string,
        userId: string,
    ) {
        try {
            // Verify ownership or membership
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { ownerId: true },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.ownerId !== userId) {
                const membership = await prisma.workspaceMembership.findUnique({
                    where: {
                        userId_workspaceId: { userId, workspaceId },
                    },
                });
                if (!membership || membership.role === 'GUEST') {
                    throw new Error(
                        'Only workspace owners and members can add projects',
                    );
                }
            }

            // Verify project exists
            const project = await prisma.project.findUnique({
                where: { id: projectId },
                select: { id: true },
            });

            if (!project) {
                throw new Error('Project not found');
            }

            // If project is already in this workspace, return it (idempotent)
            const existing = await prisma.workspaceProject.findUnique({
                where: {
                    workspaceId_projectId: { workspaceId, projectId },
                },
                include: {
                    project: {
                        include: {
                            memberships: {
                                include: {
                                    user: {
                                        select: MEMBERSHIP_USER_SELECT,
                                    },
                                },
                            },
                        },
                    },
                },
            });

            if (existing) {
                return existing;
            }

            // Calculate order
            const newOrder = await getNextOrderValue(prisma.workspaceProject, {
                workspaceId,
            });

            const workspaceProject = await prisma.workspaceProject.create({
                data: {
                    workspaceId,
                    projectId,
                    order: newOrder,
                },
                include: {
                    project: {
                        include: {
                            memberships: {
                                include: {
                                    user: {
                                        select: MEMBERSHIP_USER_SELECT,
                                    },
                                },
                            },
                        },
                    },
                },
            });

            logger.info('Added project to workspace', {
                workspaceId,
                projectId,
                order: newOrder,
            });

            return workspaceProject;
        }
        catch (error) {
            logger.error('Error adding project to workspace', {
                error,
                workspaceId,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Remove a project bookmark from a workspace
     */
    static async removeProjectFromWorkspace(
        workspaceId: string,
        projectId: string,
        userId: string,
    ) {
        try {
            // Verify ownership or membership
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { ownerId: true },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.ownerId !== userId) {
                const membership = await prisma.workspaceMembership.findUnique({
                    where: {
                        userId_workspaceId: { userId, workspaceId },
                    },
                });
                if (!membership || membership.role === 'GUEST') {
                    throw new Error(
                        'Only workspace owners and members can remove projects',
                    );
                }
            }

            await prisma.workspaceProject.delete({
                where: {
                    workspaceId_projectId: { workspaceId, projectId },
                },
            });

            logger.info('Removed project from workspace', {
                workspaceId,
                projectId,
            });

            return { workspaceId, projectId };
        }
        catch (error) {
            logger.error('Error removing project from workspace', {
                error,
                workspaceId,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Get projects in a workspace via the join table
     */
    static async getWorkspaceProjects(workspaceId: string) {
        try {
            const workspaceProjects = await prisma.workspaceProject.findMany({
                where: { workspaceId },
                include: {
                    project: {
                        include: {
                            memberships: {
                                include: {
                                    user: {
                                        select: MEMBERSHIP_USER_SELECT,
                                    },
                                },
                            },
                        },
                    },
                },
                orderBy: { order: 'asc' },
            });

            logger.info('Retrieved workspace projects', {
                workspaceId,
                count: workspaceProjects.length,
            });

            return workspaceProjects;
        }
        catch (error) {
            logger.error('Error getting workspace projects', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Determine a user's access type for a workspace
     */
    static async getWorkspaceAccessType(
        workspaceId: string,
        userId: string,
    ): Promise<WorkspaceAccessType | 'none'> {
        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: { ownerId: true },
        });
        if (!workspace) return 'none';
        if (workspace.ownerId === userId) return 'owned';

        const membership = await prisma.workspaceMembership.findUnique({
            where: { userId_workspaceId: { userId, workspaceId } },
        });
        if (membership) return 'member';

        const hasProjectAccess = await prisma.workspaceProject.findFirst({
            where: {
                workspaceId,
                project: { memberships: { some: { userId } } },
            },
        });
        if (hasProjectAccess) return 'shell';

        return 'none';
    }

    /**
     * Add a member to a workspace
     */
    static async addMember(
        workspaceId: string,
        userId: string,
        role: MembershipRole = MembershipRole.MEMBER,
        actor?: ActorContext,
    ) {
        try {
            const workspace = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Reject personal workspaces
                    const ws = await tx.workspace.findUnique({
                        where: { id: workspaceId },
                        select: { isPersonal: true },
                    });
                    if (ws?.isPersonal) {
                        throw new Error(
                            'Cannot add members to a personal workspace',
                        );
                    }

                    // Check if membership already exists
                    const existing = await tx.workspaceMembership.findUnique({
                        where: {
                            userId_workspaceId: {
                                userId,
                                workspaceId,
                            },
                        },
                        select: { role: true },
                    });

                    await tx.workspaceMembership.upsert({
                        where: {
                            userId_workspaceId: { userId, workspaceId },
                        },
                        update: { role },
                        create: { userId, workspaceId, role },
                    });

                    // Record action
                    if (actor) {
                        const memberUser = await tx.user.findUnique({
                            where: { id: userId },
                            select: {
                                email: true,
                                firstName: true,
                                lastName: true,
                            },
                        });
                        const memberName = memberUser
                            ? getFullName(memberUser)
                            : '';

                        if (existing && existing.role !== role) {
                            await ActionService.createAction(
                                {
                                    type: 'MEMBER_ROLE_CHANGED',
                                    entityType: 'WORKSPACE',
                                    entityId: workspaceId,
                                    changes: {
                                        member: {
                                            from: {
                                                userId,
                                                role: existing.role,
                                            },
                                            to: { userId, role },
                                        },
                                    },
                                    userId: actor.userId,
                                    organizationId: actor.organizationId,
                                },
                                tx,
                            );
                        }
                        else if (!existing) {
                            await ActionService.createAction(
                                {
                                    type: 'MEMBER_ADDED',
                                    entityType: 'WORKSPACE',
                                    entityId: workspaceId,
                                    changes: {
                                        member: {
                                            from: null,
                                            to: {
                                                userId,
                                                email: memberUser?.email,
                                                name: memberName,
                                                role,
                                            },
                                        },
                                    },
                                    userId: actor.userId,
                                    organizationId: actor.organizationId,
                                },
                                tx,
                            );
                        }
                    }

                    return tx.workspace.findUnique({
                        where: { id: workspaceId },
                        include: WORKSPACE_PROJECT_INCLUDE,
                    });
                },
            );

            logger.info('Added member to workspace', {
                workspaceId,
                userId,
                role,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error adding member to workspace', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Remove a member from a workspace
     */
    static async removeMember(
        workspaceId: string,
        userId: string,
        actor?: ActorContext,
    ) {
        try {
            const workspace = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const existing = await tx.workspaceMembership.findUnique({
                        where: {
                            userId_workspaceId: {
                                userId,
                                workspaceId,
                            },
                        },
                        select: { role: true },
                    });

                    const memberUser = await tx.user.findUnique({
                        where: { id: userId },
                        select: {
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    });

                    await tx.workspaceMembership.deleteMany({
                        where: { userId, workspaceId },
                    });

                    if (actor && existing) {
                        const memberName = memberUser
                            ? getFullName(memberUser)
                            : '';

                        await ActionService.createAction(
                            {
                                type: 'MEMBER_REMOVED',
                                entityType: 'WORKSPACE',
                                entityId: workspaceId,
                                changes: {
                                    member: {
                                        from: {
                                            userId,
                                            email: memberUser?.email,
                                            name: memberName,
                                            role: existing.role,
                                        },
                                        to: null,
                                    },
                                },
                                userId: actor.userId,
                                organizationId: actor.organizationId,
                            },
                            tx,
                        );
                    }

                    return tx.workspace.findUnique({
                        where: { id: workspaceId },
                        include: WORKSPACE_PROJECT_INCLUDE,
                    });
                },
            );

            logger.info('Removed member from workspace', {
                workspaceId,
                userId,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error removing member from workspace', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Get all members of a workspace
     */
    static async getWorkspaceMembers(workspaceId: string) {
        try {
            const memberships = await prisma.workspaceMembership.findMany({
                where: { workspaceId },
                include: {
                    user: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organizationRole: true,
                        },
                    },
                },
                orderBy: { createdAt: 'asc' },
            });

            return memberships.map((m) => ({
                id: m.user.id,
                clerkId: m.user.clerkId,
                email: m.user.email,
                firstName: m.user.firstName,
                lastName: m.user.lastName,
                organizationRole: m.user.organizationRole,
                workspaceRole: m.role,
                membershipId: m.id,
            }));
        }
        catch (error) {
            logger.error('Error getting workspace members', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Update a member's role in a workspace
     */
    static async updateMemberRole(
        workspaceId: string,
        userId: string,
        role: MembershipRole,
        actor?: ActorContext,
    ) {
        try {
            const workspace = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const existing = await tx.workspaceMembership.findUnique({
                        where: {
                            userId_workspaceId: {
                                userId,
                                workspaceId,
                            },
                        },
                        select: { role: true },
                    });

                    if (!existing) {
                        throw new Error('Membership not found');
                    }

                    await tx.workspaceMembership.update({
                        where: {
                            userId_workspaceId: { userId, workspaceId },
                        },
                        data: { role },
                    });

                    if (actor) {
                        await ActionService.createAction(
                            {
                                type: 'MEMBER_ROLE_CHANGED',
                                entityType: 'WORKSPACE',
                                entityId: workspaceId,
                                changes: {
                                    member: {
                                        from: {
                                            userId,
                                            role: existing.role,
                                        },
                                        to: { userId, role },
                                    },
                                },
                                userId: actor.userId,
                                organizationId: actor.organizationId,
                            },
                            tx,
                        );
                    }

                    return tx.workspace.findUnique({
                        where: { id: workspaceId },
                        include: WORKSPACE_PROJECT_INCLUDE,
                    });
                },
            );

            logger.info('Updated workspace member role', {
                workspaceId,
                userId,
                role,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error updating workspace member role', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }
}
