import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { TaskService } from './task.service';

export interface CreateProjectParams {
    name: string;
    description?: string;
    workspaceId?: string;
    ownerId: string; // User ID who is creating the project
    dueDate?: Date;
    organizationId: string; // Organization ID
}

export interface UpdateProjectParams {
    name?: string;
    description?: string;
    workspaceId?: string;
    order?: number;
}

export class ProjectService {
    /**
     * Create a new project
     */
    static async createProject(params: CreateProjectParams) {
        try {
            // Find the ProjectAdmin role
            const projectAdminRole = await prisma.role.findFirst({
                where: { name: 'Project Admin' },
            });

            if (!projectAdminRole) {
                throw new Error(
                    'Project Admin role not found. Please run the seed script.',
                );
            }

            // Create project, connect user, and assign ProjectAdmin role in a transaction
            const project = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    let workspaceId = params.workspaceId;

                    // If no workspace is provided, find or create "My Workspace"
                    if (!workspaceId) {
                        const defaultWorkspace = await tx.workspace.findFirst({
                            where: {
                                name: 'My Workspace',
                                organizationId: params.organizationId,
                                owners: {
                                    some: { id: params.ownerId },
                                },
                            },
                        });

                        if (defaultWorkspace) {
                            workspaceId = defaultWorkspace.id;
                        }
                        else {
                            // Create My Workspace
                            const newWorkspace = await tx.workspace.create({
                                data: {
                                    name: 'My Workspace',
                                    description: 'Default workspace',
                                    organizationId: params.organizationId,
                                    owners: {
                                        connect: { id: params.ownerId },
                                    },
                                    members: {
                                        connect: { id: params.ownerId },
                                    },
                                },
                            });
                            workspaceId = newWorkspace.id;
                        }
                    }

                    // Find the highest order for projects in the target workspace
                    const highestOrderProject = await tx.project.findFirst({
                        where: workspaceId
                            ? { workspaceId }
                            : {
                                organizationId: params.organizationId,
                                workspaceId: null,
                            },
                        orderBy: { order: 'desc' },
                        select: { order: true },
                    });

                    const newOrder = highestOrderProject
                        ? highestOrderProject.order + 1
                        : 0;

                    // Create the project and connect the owner
                    const newProject = await tx.project.create({
                        data: {
                            name: params.name,
                            description: params.description,
                            order: newOrder,
                            organization: {
                                connect: { id: params.organizationId },
                            },
                            ...(workspaceId && {
                                workspace: {
                                    connect: { id: workspaceId },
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

                    // Create role assignment for the project creator
                    await tx.roleAssignment.create({
                        data: {
                            roleId: projectAdminRole.id,
                            userId: params.ownerId,
                            projectId: newProject.id,
                        },
                    });

                    return newProject;
                },
            );

            logger.info(
                'Created new project with ProjectAdmin role assignment',
                {
                    projectId: project.id,
                    workspaceId: project.workspaceId,
                    ownerId: params.ownerId,
                    order: project.order,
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
                orderBy: {
                    order: 'asc',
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
            return await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const currentProject = await tx.project.findUnique({
                        where: { id: projectId },
                        include: {
                            workspace: true,
                        },
                    });

                    if (!currentProject) {
                        throw new Error('Project not found');
                    }

                    // Handle reordering if order or workspaceId changed
                    let newOrder =
                        params.order !== undefined
                            ? params.order
                            : currentProject.order;
                    const workspaceChanged =
                        params.workspaceId &&
                        params.workspaceId !== currentProject.workspaceId;
                    const orderChanged =
                        params.order !== undefined &&
                        params.order !== currentProject.order;

                    if (workspaceChanged || orderChanged) {
                        // Logic for complex reordering
                        // 1. If switching workspaces, close gap in old workspace
                        if (workspaceChanged) {
                            const oldWhere = currentProject.workspaceId
                                ? { workspaceId: currentProject.workspaceId }
                                : {
                                    organizationId:
                                          currentProject.organizationId,
                                    workspaceId: null,
                                };

                            await tx.project.updateMany({
                                where: {
                                    ...oldWhere,
                                    order: { gt: currentProject.order },
                                },
                                data: { order: { decrement: 1 } },
                            });

                            // Determine new order if not provided when switching workspaces
                            if (params.order === undefined) {
                                // Append to end of new workspace
                                const highest = await tx.project.findFirst({
                                    where: { workspaceId: params.workspaceId },
                                    orderBy: { order: 'desc' },
                                    select: { order: true },
                                });
                                newOrder = highest ? highest.order + 1 : 0;
                            }

                            // Open gap in new workspace (if order provided or shifting logic needed)
                            if (params.order !== undefined) {
                                await tx.project.updateMany({
                                    where: {
                                        workspaceId: params.workspaceId,
                                        order: { gte: params.order },
                                    },
                                    data: { order: { increment: 1 } },
                                });
                            }
                        }
                        else if (orderChanged) {
                            // Same workspace, just reorder
                            const whereClause = currentProject.workspaceId
                                ? { workspaceId: currentProject.workspaceId }
                                : {
                                    organizationId:
                                          currentProject.organizationId,
                                    workspaceId: null,
                                };

                            if (newOrder < currentProject.order) {
                                // Moving up
                                await tx.project.updateMany({
                                    where: {
                                        ...whereClause,
                                        order: {
                                            gte: newOrder,
                                            lt: currentProject.order,
                                        },
                                    },
                                    data: { order: { increment: 1 } },
                                });
                            }
                            else {
                                // Moving down
                                await tx.project.updateMany({
                                    where: {
                                        ...whereClause,
                                        order: {
                                            gt: currentProject.order,
                                            lte: newOrder,
                                        },
                                    },
                                    data: { order: { decrement: 1 } },
                                });
                            }
                        }
                    }

                    const project = await tx.project.update({
                        where: { id: projectId },
                        data: {
                            name: params.name,
                            description: params.description,
                            workspaceId: params.workspaceId,
                            order: newOrder,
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

                    logger.info('Updated project', {
                        projectId,
                        params,
                        newOrder,
                    });
                    return project;
                },
            );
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
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                // Delete all tasks in the project first
                await tx.task.deleteMany({
                    where: { projectId },
                });

                // Delete the project
                await tx.project.delete({
                    where: { id: projectId },
                });
            });

            logger.info('Deleted project and associated tasks', { projectId });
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

    /**
     * Reorder project
     */
    static async reorderProject(projectId: string, newOrder: number) {
        try {
            return await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Get the project with its current order, workspaceId, and organizationId
                    const project = await tx.project.findUnique({
                        where: { id: projectId },
                        select: {
                            order: true,
                            workspaceId: true,
                            organizationId: true,
                        },
                    });

                    if (!project) {
                        throw new Error('Project not found');
                    }

                    const currentOrder = project.order;

                    // If the order hasn't changed, return early
                    if (currentOrder === newOrder) {
                        return await tx.project.findUnique({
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
                    }

                    // Determine the scope: same workspace or same organization (if no workspace)
                    const whereClause = project.workspaceId
                        ? { workspaceId: project.workspaceId }
                        : {
                            organizationId: project.organizationId,
                            workspaceId: null,
                        };

                    // Shift other projects in the same scope
                    if (newOrder < currentOrder) {
                        // Moving up: increment order for items between newOrder and currentOrder
                        await tx.project.updateMany({
                            where: {
                                ...whereClause,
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
                        await tx.project.updateMany({
                            where: {
                                ...whereClause,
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

                    // Update the project's order
                    const updatedProject = await tx.project.update({
                        where: { id: projectId },
                        data: { order: newOrder },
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

                    logger.info('Reordered project', {
                        projectId,
                        oldOrder: currentOrder,
                        newOrder,
                    });

                    return updatedProject;
                },
            );
        }
        catch (error) {
            logger.error('Error reordering project', {
                error,
                projectId,
                newOrder,
            });
            throw error;
        }
    }

    /**
     * Copy a project to its current workspace
     * Copies: name (with prefix), description, customFields, roleAssignments, tasks, owners, members
     * Does NOT copy: accessLinks
     */
    static async copyProject(projectId: string) {
        try {
            // Get the original project with all related data
            const originalProject = await prisma.project.findUnique({
                where: { id: projectId },
                include: {
                    owners: {
                        select: { id: true },
                    },
                    members: {
                        select: { id: true },
                    },
                    customFields: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            defaultValue: true,
                            dataType: true,
                            customOptions: true,
                            color: true,
                            required: true,
                            createdById: true,
                        },
                    },
                    roleAssignments: {
                        select: {
                            roleId: true,
                            userId: true,
                        },
                    },
                    tasks: {
                        select: { id: true },
                    },
                },
            });

            if (!originalProject) {
                return null;
            }

            // Use a transaction to ensure atomicity
            const copiedProject = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Find the highest order for projects in the target workspace
                    const highestOrderProject = await tx.project.findFirst({
                        where: originalProject.workspaceId
                            ? { workspaceId: originalProject.workspaceId }
                            : {
                                organizationId:
                                      originalProject.organizationId,
                                workspaceId: null,
                            },
                        orderBy: { order: 'desc' },
                        select: { order: true },
                    });

                    const newOrder = highestOrderProject
                        ? highestOrderProject.order + 1
                        : 0;

                    // Create the new project
                    const newProject = await tx.project.create({
                        data: {
                            name: `Copy of ${originalProject.name}`,
                            description: originalProject.description,
                            order: newOrder,
                            organization: {
                                connect: { id: originalProject.organizationId },
                            },
                            ...(originalProject.workspaceId && {
                                workspace: {
                                    connect: {
                                        id: originalProject.workspaceId,
                                    },
                                },
                            }),
                            // Connect same owners (references, not copies)
                            owners: {
                                connect: originalProject.owners.map(
                                    (owner: { id: string }) => ({
                                        id: owner.id,
                                    }),
                                ),
                            },
                            // Connect same members (references, not copies)
                            members: {
                                connect: originalProject.members.map(
                                    (member: { id: string }) => ({
                                        id: member.id,
                                    }),
                                ),
                            },
                        },
                    });

                    // Create a mapping from old custom field IDs to new custom field IDs
                    const customFieldMapping = new Map<string, string>();

                    // Copy custom fields (complete copies, new objects)
                    for (const cf of originalProject.customFields) {
                        const newCustomField = await tx.customField.create({
                            data: {
                                name: cf.name,
                                description: cf.description,
                                defaultValue: cf.defaultValue,
                                dataType: cf.dataType,
                                customOptions: cf.customOptions,
                                color: cf.color,
                                required: cf.required,
                                project: {
                                    connect: { id: newProject.id },
                                },
                                createdBy: {
                                    connect: { id: cf.createdById },
                                },
                            },
                        });
                        customFieldMapping.set(cf.id, newCustomField.id);
                    }

                    // Copy role assignments (complete copies, new objects)
                    for (const ra of originalProject.roleAssignments) {
                        await tx.roleAssignment.create({
                            data: {
                                roleId: ra.roleId,
                                userId: ra.userId,
                                projectId: newProject.id,
                            },
                        });
                    }

                    return { newProject, customFieldMapping };
                },
            );

            // Copy tasks outside the transaction (TaskService has its own DB calls)
            for (const task of originalProject.tasks) {
                await TaskService.copyTask(task.id, {
                    targetProjectId: copiedProject.newProject.id,
                    customFieldMapping: copiedProject.customFieldMapping,
                });
            }

            // Fetch the complete copied project with all relations
            const fullCopiedProject = await prisma.project.findUnique({
                where: { id: copiedProject.newProject.id },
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
                    customFields: {
                        select: {
                            id: true,
                            name: true,
                            dataType: true,
                            required: true,
                        },
                    },
                    tasks: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
            });

            logger.info('Copied project', {
                originalProjectId: projectId,
                copiedProjectId: copiedProject.newProject.id,
                workspaceId: originalProject.workspaceId,
                tasksCount: originalProject.tasks.length,
                customFieldsCount: originalProject.customFields.length,
                roleAssignmentsCount: originalProject.roleAssignments.length,
            });

            return fullCopiedProject;
        }
        catch (error) {
            logger.error('Error copying project', { error, projectId });
            throw error;
        }
    }
}
