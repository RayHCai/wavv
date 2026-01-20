import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export interface CreateProjectParams {
    name: string;
    description?: string;
    workspaceId?: string;
    ownerId: string; // User ID who is creating the project
    dueDate: Date;
}

export interface UpdateProjectParams {
    name?: string;
    description?: string;
    workspaceId?: string;
}

export class ProjectService {
    /**
     * Create a new project
     */
    static async createProject(params: CreateProjectParams) {
        try {
            // Find the ProjectAdmin role
            const projectAdminRole = await prisma.role.findFirst({
                where: { name: 'ProjectAdmin' },
            });

            if (!projectAdminRole) {
                throw new Error(
                    'ProjectAdmin role not found. Please run the seed script.',
                );
            }

            // Create project, connect user, and assign ProjectAdmin role in a transaction
            const project = await prisma.$transaction(async (tx) => {
                // Create the project and connect the owner
                const newProject = await tx.project.create({
                    data: {
                        name: params.name,
                        description: params.description,
                        dueDate: params.dueDate,
                        ...(params.workspaceId && {
                            workspace: {
                                connect: { id: params.workspaceId },
                            },
                        }),
                        owners: {
                            connect: { id: params.ownerId },
                        },
                        members: {
                            connect: { id: params.ownerId },
                        },
                    },
                    include: {
                        workspace: {
                            select: {
                                id: true,
                                name: true,
                                description: true,
                            },
                        },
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

                // Create role assignment for the project creator
                await tx.roleAssignment.create({
                    data: {
                        roleId: projectAdminRole.id,
                        userId: params.ownerId,
                        projectId: newProject.id,
                    },
                });

                return newProject;
            });

            logger.info(
                'Created new project with ProjectAdmin role assignment',
                {
                    projectId: project.id,
                    workspaceId: params.workspaceId,
                    ownerId: params.ownerId,
                },
            );

            return project;
        }
        catch (error) {
            logger.error('Error creating project', {
                error,
                workspaceId: params.workspaceId,
                ownerId: params.ownerId,
            });
            throw error;
        }
    }

    /**
     * Get a project by ID
     */
    static async getProjectById(projectId: string) {
        try {
            const project = await prisma.project.findUnique({
                where: { id: projectId },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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

            return project;
        }
        catch (error) {
            logger.error('Error fetching project', { error, projectId });
            throw error;
        }
    }

    /**
     * Get all projects for a workspace
     */
    static async getProjectsByWorkspace(workspaceId: string) {
        try {
            const projects = await prisma.project.findMany({
                where: { workspaceId },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return projects;
        }
        catch (error) {
            logger.error('Error fetching projects by workspace', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Update a project
     */
    static async updateProject(projectId: string, params: UpdateProjectParams) {
        try {
            const project = await prisma.project.update({
                where: { id: projectId },
                data: {
                    name: params.name,
                    description: params.description,
                    workspaceId: params.workspaceId,
                },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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

            logger.info('Updated project', { projectId, params });

            return project;
        }
        catch (error) {
            logger.error('Error updating project', {
                error,
                projectId,
                params,
            });
            throw error;
        }
    }

    /**
     * Delete a project
     */
    static async deleteProject(projectId: string) {
        try {
            await prisma.project.delete({
                where: { id: projectId },
            });

            logger.info('Deleted project', { projectId });
        }
        catch (error) {
            logger.error('Error deleting project', { error, projectId });
            throw error;
        }
    }

    /**
     * Add an owner to a project
     */
    static async addOwner(projectId: string, userId: string) {
        try {
            const project = await prisma.project.update({
                where: { id: projectId },
                data: {
                    owners: {
                        connect: { id: userId },
                    },
                },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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

            logger.info('Added owner to project', { projectId, userId });

            return project;
        }
        catch (error) {
            logger.error('Error adding owner to project', {
                error,
                projectId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Remove an owner from a project
     */
    static async removeOwner(projectId: string, userId: string) {
        try {
            const project = await prisma.project.update({
                where: { id: projectId },
                data: {
                    owners: {
                        disconnect: { id: userId },
                    },
                },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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

            logger.info('Removed owner from project', { projectId, userId });

            return project;
        }
        catch (error) {
            logger.error('Error removing owner from project', {
                error,
                projectId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Add a member to a project
     */
    static async addMember(projectId: string, userId: string) {
        try {
            const project = await prisma.project.update({
                where: { id: projectId },
                data: {
                    members: {
                        connect: { id: userId },
                    },
                },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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

            logger.info('Added member to project', { projectId, userId });

            return project;
        }
        catch (error) {
            logger.error('Error adding member to project', {
                error,
                projectId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Remove a member from a project
     */
    static async removeMember(projectId: string, userId: string) {
        try {
            const project = await prisma.project.update({
                where: { id: projectId },
                data: {
                    members: {
                        disconnect: { id: userId },
                    },
                },
                include: {
                    workspace: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                        },
                    },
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

            logger.info('Removed member from project', { projectId, userId });

            return project;
        }
        catch (error) {
            logger.error('Error removing member from project', {
                error,
                projectId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Check if a user is an owner of a project
     */
    static async isUserOwner(
        projectId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const project = await prisma.project.findFirst({
                where: {
                    id: projectId,
                    owners: {
                        some: { id: userId },
                    },
                },
            });

            return !!project;
        }
        catch (error) {
            logger.error('Error checking if user is owner', {
                error,
                projectId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Check if a user is a member of a project
     */
    static async isUserMember(
        projectId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const project = await prisma.project.findFirst({
                where: {
                    id: projectId,
                    members: {
                        some: { id: userId },
                    },
                },
            });

            return !!project;
        }
        catch (error) {
            logger.error('Error checking if user is member', {
                error,
                projectId,
                userId,
            });
            throw error;
        }
    }
}
