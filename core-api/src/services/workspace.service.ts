import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateWorkspaceParams {
    name: string;
    description?: string;
    ownerId: string; // User ID who is creating the workspace
}

export interface UpdateWorkspaceParams {
    name?: string;
    description?: string;
}

export class WorkspaceService {
    /**
     * Create a new workspace
     */
    static async createWorkspace(params: CreateWorkspaceParams) {
        try {
            const workspace = await prisma.workspace.create({
                data: {
                    name: params.name,
                    description: params.description,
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

            logger.info('Created new workspace', {
                workspaceId: workspace.id,
                ownerId: params.ownerId,
                name: params.name,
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
            const workspace = await prisma.workspace.update({
                where: { id: workspaceId },
                data: {
                    name: params.name,
                    description: params.description,
                },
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

            logger.info('Updated workspace', {
                workspaceId,
            });

            return workspace;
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
                    projects: {
                        select: {
                            tasks: {
                                select: {
                                    status: true,
                                },
                            },
                        },
                    },
                },
            });

            // Calculate progress for each workspace
            const workspacesWithProgress = workspaces.map((ws) => {
                let totalTasks = 0;
                let completedTasks = 0;

                ws.projects.forEach((project) => {
                    project.tasks.forEach((task) => {
                        totalTasks++;
                        if (task.status === 'COMPLETED') {
                            completedTasks++;
                        }
                    });
                });

                const progress =
                    totalTasks === 0
                        ? 0
                        : Math.round((completedTasks / totalTasks) * 100);

                // Return workspace with progress, omitting the heavy projects/tasks data
                const { projects: _projects, ...workspaceData } = ws;
                return {
                    ...workspaceData,
                    progress,
                };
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
    static async deleteWorkspace(workspaceId: string) {
        try {
            const workspace = await prisma.workspace.delete({
                where: { id: workspaceId },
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
}
