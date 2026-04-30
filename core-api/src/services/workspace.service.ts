import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { ActorContext } from '@/types';
import {
    MEMBERSHIP_USER_SELECT,
    WORKSPACE_PROJECT_INCLUDE,
} from '@/utils/prisma-includes';
import { getNextOrderValue } from '@/utils/order-helpers';
import {
    recordCreateAction,
    recordUpdateAction,
    recordDeleteAction,
} from '@/utils/action-recording';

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
     * Get all workspaces owned by a user.
     * Workspaces are single-user only — no sharing.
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

            const workspaces = await prisma.workspace.findMany({
                where: { ownerId: userId },
                include: WORKSPACE_PROJECT_INCLUDE,
                orderBy: { order: 'asc' },
            });

            logger.info('Retrieved user workspaces', {
                userId,
                count: workspaces.length,
            });

            return workspaces;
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

                // Find all projects belonging to this workspace
                const workspaceProjects = await tx.workspaceProject.findMany({
                    where: { workspaceId },
                    select: { projectId: true },
                });

                const projectIds = workspaceProjects.map((wp) => wp.projectId);

                // Delete all projects in this workspace (cascades to tasks, sections, etc.)
                if (projectIds.length > 0) {
                    await tx.project.deleteMany({
                        where: { id: { in: projectIds } },
                    });
                }

                // Delete the workspace (WorkspaceProject records already gone via project cascade)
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
            // Verify ownership
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { ownerId: true },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.ownerId !== userId) {
                throw new Error('Only workspace owners can add projects');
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
            // Verify ownership
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { ownerId: true },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.ownerId !== userId) {
                throw new Error('Only workspace owners can remove projects');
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
     * Determine a user's access type for a workspace.
     * Workspaces are single-user only — either 'owned' or 'none'.
     */
    static async getWorkspaceAccessType(
        workspaceId: string,
        userId: string,
    ): Promise<'owned' | 'none'> {
        const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: { ownerId: true },
        });
        if (!workspace) return 'none';
        if (workspace.ownerId === userId) return 'owned';
        return 'none';
    }
}
