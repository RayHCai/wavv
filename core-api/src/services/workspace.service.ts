import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateWorkspaceParams {
    name: string;
    description?: string;
    ownerId: string; // User ID who is creating the workspace
    organizationId: string; // Organization ID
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
            // Find the highest order in the organization
            const highestOrderWorkspace = await prisma.workspace.findFirst({
                where: { organizationId: params.organizationId },
                orderBy: { order: 'desc' },
                select: { order: true },
            });

            const newOrder = highestOrderWorkspace
                ? highestOrderWorkspace.order + 1
                : 0;

            const workspace = await prisma.workspace.create({
                data: {
                    name: params.name,
                    description: params.description,
                    order: newOrder,
                    organization: {
                        connect: { id: params.organizationId },
                    },
                    owners: {
                        connect: { id: params.ownerId },
                    },
                    members: {
                        connect: { id: params.ownerId },
                    },
                },
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            logger.info('Created new workspace', {
                workspaceId: workspace.id,
                ownerId: params.ownerId,
                name: params.name,
                order: newOrder,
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
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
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
    ) {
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
                    const newOrder =
                        params.order !== undefined
                            ? params.order
                            : currentOrder;

                    // Handle reordering if order changed
                    if (
                        params.order !== undefined &&
                        params.order !== currentOrder
                    ) {
                        if (newOrder < currentOrder) {
                            // Moving up: increment order for items between newOrder and currentOrder
                            await tx.workspace.updateMany({
                                where: {
                                    organizationId: workspace.organizationId,
                                    order: {
                                        gte: newOrder,
                                        lt: currentOrder,
                                    },
                                },
                                data: {
                                    order: {
                                        increment: 1,
                                    },
                                },
                            });
                        }
                        else {
                            // Moving down: decrement order for items between currentOrder and newOrder
                            await tx.workspace.updateMany({
                                where: {
                                    organizationId: workspace.organizationId,
                                    order: {
                                        gt: currentOrder,
                                        lte: newOrder,
                                    },
                                },
                                data: {
                                    order: {
                                        decrement: 1,
                                    },
                                },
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
                        include: {
                            owners: {
                                select: {
                                    id: true,
                                    clerkId: true,
                                    email: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                            members: {
                                select: {
                                    id: true,
                                    clerkId: true,
                                    email: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                        },
                    });

                    logger.info('Updated workspace', {
                        workspaceId,
                        params,
                    });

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
    static async addMember(workspaceId: string, userId: string) {
        try {
            const workspace = await prisma.workspace.update({
                where: { id: workspaceId },
                data: {
                    members: {
                        connect: { id: userId },
                    },
                },
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            logger.info('Added member to workspace', {
                workspaceId,
                userId,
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
    static async removeMember(workspaceId: string, userId: string) {
        try {
            const workspace = await prisma.workspace.update({
                where: { id: workspaceId },
                data: {
                    members: {
                        disconnect: { id: userId },
                    },
                },
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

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
     * Add an owner to workspace
     */
    static async addOwner(workspaceId: string, userId: string) {
        try {
            const workspace = await prisma.workspace.update({
                where: { id: workspaceId },
                data: {
                    owners: {
                        connect: { id: userId },
                    },
                },
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            logger.info('Added owner to workspace', {
                workspaceId,
                userId,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error adding owner to workspace', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Remove an owner from workspace
     */
    static async removeOwner(workspaceId: string, userId: string) {
        try {
            const workspace = await prisma.workspace.update({
                where: { id: workspaceId },
                data: {
                    owners: {
                        disconnect: { id: userId },
                    },
                },
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            logger.info('Removed owner from workspace', {
                workspaceId,
                userId,
            });

            return workspace;
        }
        catch (error) {
            logger.error('Error removing owner from workspace', {
                error,
                workspaceId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Get all workspaces for a user (either as owner or member)
     */
    static async getUserWorkspaces(userId: string) {
        try {
            // Ensure "My Workspace" exists for the user
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: { organizationId: true },
            });

            if (user?.organizationId) {
                const myWorkspace = await prisma.workspace.findFirst({
                    where: {
                        name: 'My Workspace',
                        organizationId: user.organizationId,
                        owners: {
                            some: {
                                id: userId,
                            },
                        },
                    },
                });

                if (!myWorkspace) {
                    await this.createWorkspace({
                        name: 'My Workspace',
                        description: 'Default workspace',
                        ownerId: userId,
                        organizationId: user.organizationId,
                    });
                }
            }

            const workspaces = await prisma.workspace.findMany({
                where: {
                    OR: [
                        {
                            owners: {
                                some: {
                                    id: userId,
                                },
                            },
                        },
                        {
                            members: {
                                some: {
                                    id: userId,
                                },
                            },
                        },
                    ],
                },
                include: {
                    owners: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    members: {
                        select: {
                            id: true,
                            clerkId: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    projects: {
                        select: {
                            id: true,
                            tasks: {
                                select: {
                                    id: true,
                                },
                            },
                        },
                    },
                },
                orderBy: {
                    order: 'asc',
                },
            });

            // Calculate progress for each workspace
            const workspacesWithProgress = workspaces.map(
                (ws: (typeof workspaces)[number]) => {
                    const { projects: _projects, ...workspaceData } = ws;
                    return {
                        ...workspaceData,
                    };
                },
            );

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
            const workspace = await prisma.workspace.findFirst({
                where: {
                    id: workspaceId,
                    owners: {
                        some: {
                            id: userId,
                        },
                    },
                },
            });

            return !!workspace;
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
     * Check if user is a member (or owner) of the workspace
     */
    static async isUserMember(
        workspaceId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const workspace = await prisma.workspace.findFirst({
                where: {
                    id: workspaceId,
                    OR: [
                        {
                            owners: {
                                some: {
                                    id: userId,
                                },
                            },
                        },
                        {
                            members: {
                                some: {
                                    id: userId,
                                },
                            },
                        },
                    ],
                },
            });

            return !!workspace;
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
    static async deleteWorkspace(workspaceId: string, userId: string) {
        try {
            const workspace = await prisma.workspace.findUnique({
                where: { id: workspaceId },
                select: { name: true, organizationId: true },
            });

            if (!workspace) {
                throw new Error('Workspace not found');
            }

            if (workspace.name === 'My Workspace') {
                throw new Error('Cannot delete "My Workspace"');
            }

            // Ensure "My Workspace" exists for the user to move projects to
            let myWorkspace = await prisma.workspace.findFirst({
                where: {
                    name: 'My Workspace',
                    organizationId: workspace.organizationId,
                    owners: { some: { id: userId } },
                },
            });

            if (!myWorkspace) {
                // Should exist for active users, but create if missing (defensive)
                myWorkspace = await prisma.workspace.create({
                    data: {
                        name: 'My Workspace',
                        description: 'Default workspace',
                        owners: { connect: { id: userId } },
                        organizationId: workspace.organizationId,
                    },
                });
            }

            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                // Move projects to My Workspace
                await tx.project.updateMany({
                    where: { workspaceId },
                    data: { workspaceId: myWorkspace.id },
                });

                // Delete the workspace
                await tx.workspace.delete({
                    where: { id: workspaceId },
                });
            });

            logger.info('Deleted workspace and moved projects', {
                workspaceId,
                workspaceName: workspace.name,
                movedToWorkspaceId: myWorkspace.id,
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
                    // Get the workspace with its current order and organizationId
                    const workspace = await tx.workspace.findUnique({
                        where: { id: workspaceId },
                        select: { order: true, organizationId: true },
                    });

                    if (!workspace) {
                        throw new Error('Workspace not found');
                    }

                    const currentOrder = workspace.order;

                    // If the order hasn't changed, return early
                    if (currentOrder === newOrder) {
                        return await tx.workspace.findUnique({
                            where: { id: workspaceId },
                            include: {
                                owners: {
                                    select: {
                                        id: true,
                                        email: true,
                                        firstName: true,
                                        lastName: true,
                                    },
                                },
                                members: {
                                    select: {
                                        id: true,
                                        email: true,
                                        firstName: true,
                                        lastName: true,
                                    },
                                },
                            },
                        });
                    }

                    // Shift other workspaces in the same organization
                    if (newOrder < currentOrder) {
                        // Moving up: increment order for items between newOrder and currentOrder
                        await tx.workspace.updateMany({
                            where: {
                                organizationId: workspace.organizationId,
                                order: {
                                    gte: newOrder,
                                    lt: currentOrder,
                                },
                            },
                            data: {
                                order: {
                                    increment: 1,
                                },
                            },
                        });
                    }
                    else {
                        // Moving down: decrement order for items between currentOrder and newOrder
                        await tx.workspace.updateMany({
                            where: {
                                organizationId: workspace.organizationId,
                                order: {
                                    gt: currentOrder,
                                    lte: newOrder,
                                },
                            },
                            data: {
                                order: {
                                    decrement: 1,
                                },
                            },
                        });
                    }

                    // Update the workspace's order
                    const updatedWorkspace = await tx.workspace.update({
                        where: { id: workspaceId },
                        data: { order: newOrder },
                        include: {
                            owners: {
                                select: {
                                    id: true,
                                    clerkId: true,
                                    email: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                            members: {
                                select: {
                                    id: true,
                                    clerkId: true,
                                    email: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                        },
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
