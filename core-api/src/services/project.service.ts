import { Prisma, MembershipRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { generateSlug } from '@/utils/slug';
import { TaskService } from './task.service';
import { ActionService } from './action.service';
import {
    computeChanges,
    computeCreateChanges,
    computeDeleteChanges,
} from '@/utils/action-helpers';
import { ActorContext } from '@/types';

export interface CreateProjectParams {
    name: string;
    description?: string;
    ownerId: string;
    dueDate?: Date;
    organizationId: string;
}

export interface UpdateProjectParams {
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

const PROJECT_INCLUDE = {
    ...MEMBERSHIP_INCLUDE,
};

export class ProjectService {
    /**
     * Create a new project
     */
    static async createProject(params: CreateProjectParams) {
        try {
            const project = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Find the highest order for projects in the organization
                    const highestOrderProject = await tx.project.findFirst({
                        where: { organizationId: params.organizationId },
                        orderBy: { order: 'desc' },
                        select: { order: true },
                    });

                    const newOrder = highestOrderProject
                        ? highestOrderProject.order + 1
                        : 0;

                    // Create the project at org level
                    const newProject = await tx.project.create({
                        data: {
                            name: params.name,
                            slug: generateSlug(params.name),
                            description: params.description,
                            order: newOrder,
                            organizationId: params.organizationId,
                            createdById: params.ownerId,
                        },
                    });

                    // Create OWNER membership for the creator
                    await tx.projectMembership.create({
                        data: {
                            userId: params.ownerId,
                            projectId: newProject.id,
                            role: MembershipRole.OWNER,
                        },
                    });

                    // Bookmark in creator's personal workspace
                    const personalWs = await tx.workspace.findFirst({
                        where: {
                            ownerId: params.ownerId,
                            isPersonal: true,
                            organizationId: params.organizationId,
                        },
                    });
                    if (personalWs) {
                        const highestOrder =
                            await tx.workspaceProject.findFirst({
                                where: { workspaceId: personalWs.id },
                                orderBy: { order: 'desc' },
                                select: { order: true },
                            });
                        await tx.workspaceProject.create({
                            data: {
                                workspaceId: personalWs.id,
                                projectId: newProject.id,
                                order: highestOrder
                                    ? highestOrder.order + 1
                                    : 0,
                            },
                        });
                    }

                    // Record action
                    await ActionService.createAction(
                        {
                            type: 'CREATED',
                            entityType: 'PROJECT',
                            entityId: newProject.id,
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

                    // Re-fetch with includes
                    return tx.project.findUnique({
                        where: { id: newProject.id },
                        include: PROJECT_INCLUDE,
                    });
                },
            );

            logger.info('Created new project', {
                projectId: project?.id,
                ownerId: params.ownerId,
                order: project?.order,
            });

            return project;
        }
        catch (error) {
            logger.error('Error creating project', {
                error,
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
                include: PROJECT_INCLUDE,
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
            const workspaceProjects = await prisma.workspaceProject.findMany({
                where: { workspaceId },
                include: {
                    project: { include: PROJECT_INCLUDE },
                },
                orderBy: { order: 'asc' },
            });

            return workspaceProjects.map((wp) => wp.project);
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
     * Get all projects for an organization with optional filters
     */
    static async getAllProjects(
        organizationId: string,
        options?: {
            search?: string;
            archived?: 'true' | 'false' | 'all';
        },
    ) {
        try {
            const where: Prisma.ProjectWhereInput = {
                organizationId,
                ...(options?.archived === 'true'
                    ? { isArchived: true }
                    : options?.archived === 'false'
                        ? { isArchived: false }
                        : {}),
                ...(options?.search
                    ? {
                        name: {
                            contains: options.search,
                            mode: 'insensitive',
                        },
                    }
                    : {}),
            };

            const projects = await prisma.project.findMany({
                where,
                include: PROJECT_INCLUDE,
                orderBy: { updatedAt: 'desc' },
            });

            return projects;
        }
        catch (error) {
            logger.error('Error fetching projects', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Update a project
     */
    static async updateProject(
        projectId: string,
        params: UpdateProjectParams,
        actor?: ActorContext,
    ) {
        try {
            return await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const currentProject = await tx.project.findUnique({
                        where: { id: projectId },
                        select: {
                            name: true,
                            description: true,
                            order: true,
                            organizationId: true,
                        },
                    });

                    if (!currentProject) {
                        throw new Error('Project not found');
                    }

                    const newOrder =
                        params.order !== undefined
                            ? params.order
                            : currentProject.order;
                    const orderChanged =
                        params.order !== undefined &&
                        params.order !== currentProject.order;

                    if (orderChanged) {
                        const whereClause = {
                            organizationId: currentProject.organizationId,
                        };

                        if (newOrder < currentProject.order) {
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

                    const project = await tx.project.update({
                        where: { id: projectId },
                        data: {
                            name: params.name,
                            description: params.description,
                            order: newOrder,
                        },
                        include: PROJECT_INCLUDE,
                    });

                    // Record action
                    if (actor) {
                        const changes = computeChanges(
                            currentProject,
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
                                    entityType: 'PROJECT',
                                    entityId: projectId,
                                    changes,
                                    userId: actor.userId,
                                    organizationId: actor.organizationId,
                                },
                                tx,
                            );
                        }
                    }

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
    static async deleteProject(projectId: string, actor?: ActorContext) {
        try {
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                const projectData = await tx.project.findUnique({
                    where: { id: projectId },
                    select: {
                        name: true,
                        description: true,
                        organizationId: true,
                    },
                });

                if (actor && projectData) {
                    await ActionService.createAction(
                        {
                            type: 'DELETED',
                            entityType: 'PROJECT',
                            entityId: projectId,
                            changes: computeDeleteChanges(projectData, [
                                'name',
                                'description',
                            ]),
                            userId: actor.userId,
                            organizationId: actor.organizationId,
                        },
                        tx,
                    );
                }

                await tx.task.deleteMany({
                    where: { projectId },
                });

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
     * Archive (soft-delete) a project
     */
    static async archiveProject(projectId: string, actor?: ActorContext) {
        try {
            const project = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const projectData = await tx.project.findUnique({
                        where: { id: projectId },
                        select: { name: true, organizationId: true },
                    });

                    const updated = await tx.project.update({
                        where: { id: projectId },
                        data: { isArchived: true },
                        include: PROJECT_INCLUDE,
                    });

                    if (actor && projectData) {
                        await ActionService.createAction(
                            {
                                type: 'ARCHIVED',
                                entityType: 'PROJECT',
                                entityId: projectId,
                                changes: {
                                    isArchived: { from: false, to: true },
                                },
                                userId: actor.userId,
                                organizationId: actor.organizationId,
                            },
                            tx,
                        );
                    }

                    return updated;
                },
            );

            logger.info('Archived project', { projectId });
            return project;
        }
        catch (error) {
            logger.error('Error archiving project', { error, projectId });
            throw error;
        }
    }

    /**
     * Add a member to a project
     */
    static async addMember(
        projectId: string,
        userId: string,
        role: MembershipRole = MembershipRole.MEMBER,
        actor?: ActorContext,
    ) {
        try {
            const project = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Check if membership already exists (to detect add vs role change)
                    const existing = await tx.projectMembership.findUnique({
                        where: { userId_projectId: { userId, projectId } },
                        select: { role: true },
                    });

                    await tx.projectMembership.upsert({
                        where: {
                            userId_projectId: { userId, projectId },
                        },
                        update: { role },
                        create: { userId, projectId, role },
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
                            // Role changed
                            await ActionService.createAction(
                                {
                                    type: 'MEMBER_ROLE_CHANGED',
                                    entityType: 'PROJECT',
                                    entityId: projectId,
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
                            // New member
                            await ActionService.createAction(
                                {
                                    type: 'MEMBER_ADDED',
                                    entityType: 'PROJECT',
                                    entityId: projectId,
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

                    return tx.project.findUnique({
                        where: { id: projectId },
                        include: PROJECT_INCLUDE,
                    });
                },
            );

            logger.info('Added member to project', {
                projectId,
                userId,
                role,
            });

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
    static async removeMember(
        projectId: string,
        userId: string,
        actor?: ActorContext,
    ) {
        try {
            const project = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Fetch existing membership before deletion
                    const existing = await tx.projectMembership.findUnique({
                        where: { userId_projectId: { userId, projectId } },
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

                    await tx.projectMembership.deleteMany({
                        where: { userId, projectId },
                    });

                    // Record action
                    if (actor && existing) {
                        const memberName = memberUser
                            ? `${memberUser.firstName ?? ''} ${memberUser.lastName ?? ''}`.trim()
                            : '';

                        await ActionService.createAction(
                            {
                                type: 'MEMBER_REMOVED',
                                entityType: 'PROJECT',
                                entityId: projectId,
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

                    return tx.project.findUnique({
                        where: { id: projectId },
                        include: PROJECT_INCLUDE,
                    });
                },
            );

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
     * Get all members of a project
     */
    static async getProjectMembers(projectId: string) {
        try {
            const memberships = await prisma.projectMembership.findMany({
                where: { projectId },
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
                projectRole: m.role,
                membershipId: m.id,
            }));
        }
        catch (error) {
            logger.error('Error getting project members', {
                error,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Update a member's role in a project
     */
    static async updateMemberRole(
        projectId: string,
        userId: string,
        role: MembershipRole,
        actor?: ActorContext,
    ) {
        try {
            const project = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const existing = await tx.projectMembership.findUnique({
                        where: { userId_projectId: { userId, projectId } },
                        select: { role: true },
                    });

                    if (!existing) {
                        throw new Error('Membership not found');
                    }

                    // Prevent demoting the last OWNER
                    if (
                        existing.role === MembershipRole.OWNER &&
                        role !== MembershipRole.OWNER
                    ) {
                        const ownerCount = await tx.projectMembership.count({
                            where: {
                                projectId,
                                role: MembershipRole.OWNER,
                            },
                        });
                        if (ownerCount <= 1) {
                            throw new Error(
                                'Cannot change role: project must have at least one owner',
                            );
                        }
                    }

                    await tx.projectMembership.update({
                        where: { userId_projectId: { userId, projectId } },
                        data: { role },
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

                        await ActionService.createAction(
                            {
                                type: 'MEMBER_ROLE_CHANGED',
                                entityType: 'PROJECT',
                                entityId: projectId,
                                changes: {
                                    member: {
                                        from: {
                                            userId,
                                            email: memberUser?.email,
                                            name: memberName,
                                            role: existing.role,
                                        },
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

                    return tx.project.findUnique({
                        where: { id: projectId },
                        include: PROJECT_INCLUDE,
                    });
                },
            );

            logger.info('Updated member role in project', {
                projectId,
                userId,
                role,
            });

            return project;
        }
        catch (error) {
            logger.error('Error updating member role in project', {
                error,
                projectId,
                userId,
                role,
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
            const membership = await prisma.projectMembership.findUnique({
                where: { userId_projectId: { userId, projectId } },
                select: { role: true },
            });

            return membership?.role === MembershipRole.OWNER;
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
     * Check if a user is a member (any role) of a project
     */
    static async isUserMember(
        projectId: string,
        userId: string,
    ): Promise<boolean> {
        try {
            const membership = await prisma.projectMembership.findUnique({
                where: { userId_projectId: { userId, projectId } },
            });

            return !!membership;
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
                    const project = await tx.project.findUnique({
                        where: { id: projectId },
                        select: {
                            order: true,
                            organizationId: true,
                        },
                    });

                    if (!project) {
                        throw new Error('Project not found');
                    }

                    const currentOrder = project.order;

                    if (currentOrder === newOrder) {
                        return await tx.project.findUnique({
                            where: { id: projectId },
                            include: PROJECT_INCLUDE,
                        });
                    }

                    const whereClause = {
                        organizationId: project.organizationId,
                    };

                    if (newOrder < currentOrder) {
                        await tx.project.updateMany({
                            where: {
                                ...whereClause,
                                order: { gte: newOrder, lt: currentOrder },
                            },
                            data: { order: { increment: 1 } },
                        });
                    }
                    else {
                        await tx.project.updateMany({
                            where: {
                                ...whereClause,
                                order: { gt: currentOrder, lte: newOrder },
                            },
                            data: { order: { decrement: 1 } },
                        });
                    }

                    const updatedProject = await tx.project.update({
                        where: { id: projectId },
                        data: { order: newOrder },
                        include: PROJECT_INCLUDE,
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
     * Copies: name (with prefix), description, customFields, memberships, tasks
     * Does NOT copy: accessLinks
     */
    static async copyProject(projectId: string, actor?: ActorContext) {
        try {
            const originalProject = await prisma.project.findUnique({
                where: { id: projectId },
                include: {
                    memberships: {
                        select: { userId: true, role: true },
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
                            order: true,
                            createdById: true,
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

            const copiedProject = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const highestOrderProject = await tx.project.findFirst({
                        where: {
                            organizationId: originalProject.organizationId,
                        },
                        orderBy: { order: 'desc' },
                        select: { order: true },
                    });

                    const newOrder = highestOrderProject
                        ? highestOrderProject.order + 1
                        : 0;

                    const newProject = await tx.project.create({
                        data: {
                            name: `Copy of ${originalProject.name}`,
                            description: originalProject.description,
                            order: newOrder,
                            organizationId: originalProject.organizationId,
                            createdById: originalProject.createdById,
                        },
                    });

                    // Copy memberships
                    for (const m of originalProject.memberships) {
                        await tx.projectMembership.create({
                            data: {
                                userId: m.userId,
                                projectId: newProject.id,
                                role: m.role,
                            },
                        });
                    }

                    // Copy custom fields
                    const customFieldMapping = new Map<string, string>();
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
                                order: cf.order,
                                projectId: newProject.id,
                                createdById: cf.createdById,
                            },
                        });
                        customFieldMapping.set(cf.id, newCustomField.id);
                    }

                    return { newProject, customFieldMapping };
                },
            );

            // Copy tasks outside the transaction
            for (const task of originalProject.tasks) {
                await TaskService.copyTask(task.id, {
                    targetProjectId: copiedProject.newProject.id,
                    customFieldMapping: copiedProject.customFieldMapping,
                });
            }

            const fullCopiedProject = await prisma.project.findUnique({
                where: { id: copiedProject.newProject.id },
                include: {
                    ...PROJECT_INCLUDE,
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

            if (actor) {
                await ActionService.createAction({
                    type: 'CREATED',
                    entityType: 'PROJECT',
                    entityId: copiedProject.newProject.id,
                    changes: {
                        copiedFrom: { from: null, to: projectId },
                        name: { from: null, to: copiedProject.newProject.name },
                    },
                    userId: actor.userId,
                    organizationId: originalProject.organizationId,
                });
            }

            logger.info('Copied project', {
                originalProjectId: projectId,
                copiedProjectId: copiedProject.newProject.id,
                tasksCount: originalProject.tasks.length,
                customFieldsCount: originalProject.customFields.length,
                membershipsCount: originalProject.memberships.length,
            });

            return fullCopiedProject;
        }
        catch (error) {
            logger.error('Error copying project', { error, projectId });
            throw error;
        }
    }

    static async lockProject(projectId: string, actor: ActorContext) {
        const project = await prisma.project.update({
            where: { id: projectId },
            data: { isLocked: true, lockedAt: new Date() },
            include: PROJECT_INCLUDE,
        });

        await ActionService.createAction({
            type: 'PROJECT_LOCKED',
            entityType: 'PROJECT',
            entityId: projectId,
            changes: { isLocked: { from: false, to: true } },
            ...actor,
        });

        return project;
    }

    static async unlockProject(projectId: string, actor: ActorContext) {
        const project = await prisma.project.update({
            where: { id: projectId },
            data: { isLocked: false, lockedAt: null },
            include: PROJECT_INCLUDE,
        });

        await ActionService.createAction({
            type: 'PROJECT_UNLOCKED',
            entityType: 'PROJECT',
            entityId: projectId,
            changes: { isLocked: { from: true, to: false } },
            ...actor,
        });

        return project;
    }
}
