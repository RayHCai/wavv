import { Prisma, MembershipRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { generateSlug } from '@/utils/slug';
import { ActionService } from './action.service';
import {
    computeChanges,
    computeCreateChanges,
    computeDeleteChanges,
} from '@/utils/action-helpers';
import { ActorContext } from '@/types';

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

const MEMBERSHIP_USER_SELECT = {
    id: true,
    clerkId: true,
    email: true,
    firstName: true,
    lastName: true,
};

const MEMBERSHIP_INCLUDE = {
    memberships: {
        include: {
            user: {
                select: MEMBERSHIP_USER_SELECT,
            },
        },
    },
};

export class WorkspaceService {
    /**
     * Create a new workspace
     */
    static async createWorkspace(params: CreateWorkspaceParams) {
        try {
            const highestOrderWorkspace = await prisma.workspace.findFirst({
                where: { organizationId: params.organizationId },
                orderBy: { order: 'desc' },
                select: { order: true },
            });

            const newOrder = highestOrderWorkspace
                ? highestOrderWorkspace.order + 1
                : 0;

            const workspace = await prisma.$transaction(async (tx) => {
                const ws = await tx.workspace.create({
                    data: {
                        name: params.name,
                        slug: params.isPersonal
                            ? undefined
                            : generateSlug(params.name),
                        description: params.description,
                        order: newOrder,
                        isPersonal: params.isPersonal ?? false,
                        organizationId: params.organizationId,
                    },
                    include: MEMBERSHIP_INCLUDE,
                });

                // Create OWNER membership for the creator
                await tx.workspaceMembership.create({
                    data: {
                        userId: params.ownerId,
                        workspaceId: ws.id,
                        role: MembershipRole.OWNER,
                    },
                });

                // Record action
                await ActionService.createAction(
                    {
                        type: 'CREATED',
                        entityType: 'WORKSPACE',
                        entityId: ws.id,
                        changes: computeCreateChanges(
                            {
                                name: params.name,
                                description: params.description,
                            },
                            ['name', 'description'],
                        ),
                        userId: params.ownerId,
                        organizationId: params.organizationId,
                    },
                    tx,
                );

                // Re-fetch with memberships
                return tx.workspace.findUnique({
                    where: { id: ws.id },
                    include: MEMBERSHIP_INCLUDE,
                });
            });

            logger.info('Created new workspace', {
                workspaceId: workspace?.id,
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
                include: MEMBERSHIP_INCLUDE,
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
                            organizationId: true,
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
                                    organizationId: workspace.organizationId,
                                    order: { gte: newOrder, lt: currentOrder },
                                },
                                data: { order: { increment: 1 } },
                            });
                        }
                        else {
                            await tx.workspace.updateMany({
                                where: {
                                    organizationId: workspace.organizationId,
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
                        include: MEMBERSHIP_INCLUDE,
                    });

                    // Record action
                    if (actor) {
                        const changes = computeChanges(
                            workspace,
                            {
                                name: params.name,
                                description: params.description,
                            },
                            ['name', 'description'],
                        );
                        if (changes) {
                            await ActionService.createAction(
                                {
                                    type: 'UPDATED',
                                    entityType: 'WORKSPACE',
                                    entityId: workspaceId,
                                    changes,
                                    userId: actor.userId,
                                    organizationId: actor.organizationId,
                                },
                                tx,
                            );
                        }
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
     * Add a member to workspace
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
                    // Check if membership already exists
                    const existing = await tx.workspaceMembership.findUnique({
                        where: { userId_workspaceId: { userId, workspaceId } },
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
                            ? `${memberUser.firstName ?? ''} ${memberUser.lastName ?? ''}`.trim()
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
                        include: MEMBERSHIP_INCLUDE,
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
     * Remove a member from workspace
     */
    static async removeMember(
        workspaceId: string,
        userId: string,
        actor?: ActorContext,
    ) {
        try {
            const workspace = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Fetch existing membership before deletion
                    const existing = await tx.workspaceMembership.findUnique({
                        where: { userId_workspaceId: { userId, workspaceId } },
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

                    // Record action
                    if (actor && existing) {
                        const memberName = memberUser
                            ? `${memberUser.firstName ?? ''} ${memberUser.lastName ?? ''}`.trim()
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
                        include: MEMBERSHIP_INCLUDE,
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
     * Get all workspaces for a user (via memberships, or all org workspaces for admins)
     */
    static async getUserWorkspaces(userId: string, organizationRole?: string) {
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
                        organizationId: user.organizationId,
                        memberships: {
                            some: { userId, role: MembershipRole.OWNER },
                        },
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

            // Admins see all workspaces in their organization
            const whereClause =
                organizationRole === 'ADMIN' && user?.organizationId
                    ? { organizationId: user.organizationId }
                    : { memberships: { some: { userId } } };

            const workspaces = await prisma.workspace.findMany({
                where: whereClause,
                include: {
                    ...MEMBERSHIP_INCLUDE,
                    projects: {
                        select: {
                            id: true,
                            tasks: { select: { id: true } },
                        },
                    },
                },
                orderBy: { order: 'asc' },
            });

            const workspacesWithProgress = workspaces.map((ws) => {
                const { projects: _projects, ...workspaceData } = ws;
                return { ...workspaceData };
            });

            logger.info('Retrieved user workspaces', {
                userId,
                workspacesCount: workspacesWithProgress.length,
            });

            return workspacesWithProgress;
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
     * Check if user is an owner of the workspace
     */
    static async isUserOwner(
        workspaceId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const membership = await prisma.workspaceMembership.findUnique({
                where: { userId_workspaceId: { userId, workspaceId } },
                select: { role: true },
            });

            return membership?.role === MembershipRole.OWNER;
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
     * Check if user is a member (any role) of the workspace
     */
    static async isUserMember(
        workspaceId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const membership = await prisma.workspaceMembership.findUnique({
                where: { userId_workspaceId: { userId, workspaceId } },
            });

            return !!membership;
        }
        catch (error) {
            logger.error('Error checking if user is member', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Delete workspace (admin only)
     */
    static async deleteWorkspace(
        workspaceId: string,
        userId: string,
        actor?: ActorContext,
    ) {
        try {
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { name: true, organizationId: true, isPersonal: true },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.isPersonal) {
                throw new Error('Cannot delete personal workspace');
            }

            // Find or create personal workspace for the user
            let personalWorkspace = await prisma.workspace.findFirst({
                where: {
                    isPersonal: true,
                    organizationId: workspace.organizationId,
                    memberships: {
                        some: { userId, role: MembershipRole.OWNER },
                    },
                },
            });

            if (!personalWorkspace) {
                personalWorkspace = await prisma.workspace.create({
                    data: {
                        name: 'My Workspace',
                        description: 'Personal workspace',
                        isPersonal: true,
                        organizationId: workspace.organizationId,
                    },
                });
                await prisma.workspaceMembership.create({
                    data: {
                        userId,
                        workspaceId: personalWorkspace.id,
                        role: MembershipRole.OWNER,
                    },
                });
            }

            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                // Record action before delete
                if (actor) {
                    await ActionService.createAction(
                        {
                            type: 'DELETED',
                            entityType: 'WORKSPACE',
                            entityId: workspaceId,
                            changes: computeDeleteChanges(workspace, ['name']),
                            userId: actor.userId,
                            organizationId: actor.organizationId,
                        },
                        tx,
                    );
                }

                await tx.project.updateMany({
                    where: { workspaceId },
                    data: { workspaceId: personalWorkspace.id },
                });

                await tx.workspace.delete({
                    where: { id: workspaceId },
                });
            });

            logger.info('Deleted workspace and moved projects', {
                workspaceId,
                workspaceName: workspace.name,
                movedToWorkspaceId: personalWorkspace.id,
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
     * Reorder workspace
     */
    static async reorderWorkspace(workspaceId: string, newOrder: number) {
        try {
            return await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const workspace = await tx.workspace.findUnique({
                        where: { id: workspaceId },
                        select: { order: true, organizationId: true },
                    });

                    if (!workspace) {
                        throw new Error('Workspace not found');
                    }

                    const currentOrder = workspace.order;

                    if (currentOrder === newOrder) {
                        return await tx.workspace.findUnique({
                            where: { id: workspaceId },
                            include: MEMBERSHIP_INCLUDE,
                        });
                    }

                    if (newOrder < currentOrder) {
                        await tx.workspace.updateMany({
                            where: {
                                organizationId: workspace.organizationId,
                                order: { gte: newOrder, lt: currentOrder },
                            },
                            data: { order: { increment: 1 } },
                        });
                    }
                    else {
                        await tx.workspace.updateMany({
                            where: {
                                organizationId: workspace.organizationId,
                                order: { gt: currentOrder, lte: newOrder },
                            },
                            data: { order: { decrement: 1 } },
                        });
                    }

                    const updatedWorkspace = await tx.workspace.update({
                        where: { id: workspaceId },
                        data: { order: newOrder },
                        include: MEMBERSHIP_INCLUDE,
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
}
