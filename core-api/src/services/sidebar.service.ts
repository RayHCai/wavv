import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { MEMBERSHIP_USER_SELECT } from '@/utils/prisma-includes';
import { getNextOrderValue } from '@/utils/order-helpers';
import { WorkspaceService } from './workspace.service';

export interface SidebarProjectItem {
    type: 'project';
    order: number;
    workspaceProjectId: string;
    project: any;
    isShared: boolean;
}

export interface SidebarWorkspaceItem {
    type: 'workspace';
    order: number;
    workspace: any;
}

export type SidebarItem = SidebarProjectItem | SidebarWorkspaceItem;

const SIDEBAR_PROJECT_INCLUDE = {
    project: {
        include: {
            createdBy: {
                select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    email: true,
                },
            },
            memberships: {
                include: {
                    user: { select: MEMBERSHIP_USER_SELECT },
                },
            },
        },
    },
};

export class SidebarService {
    /**
     * Ensure the user has a personal workspace (root container for top-level projects).
     * Returns the personal workspace.
     */
    static async ensurePersonalWorkspace(userId: string) {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { organizationId: true },
        });

        if (!user?.organizationId) {
            throw new Error('User must belong to an organization');
        }

        let personalWs = await prisma.workspace.findFirst({
            where: { isPersonal: true, ownerId: userId },
        });

        if (!personalWs) {
            personalWs = await WorkspaceService.createWorkspace({
                name: 'My Workspace',
                description: 'Personal workspace',
                ownerId: userId,
                organizationId: user.organizationId,
                isPersonal: true,
            });
        }

        return personalWs;
    }

    /**
     * Get unified sidebar items for a user.
     * Merges non-personal workspaces and personal-workspace projects
     * into a single ordered list.
     */
    static async getSidebarItems(userId: string): Promise<SidebarItem[]> {
        try {
            const personalWs = await this.ensurePersonalWorkspace(userId);

            // Fetch top-level projects (personal workspace entries)
            const topLevelProjects = await prisma.workspaceProject.findMany({
                where: { workspaceId: personalWs.id },
                include: SIDEBAR_PROJECT_INCLUDE,
                orderBy: { order: 'asc' },
            });

            // Fetch non-personal workspaces with their projects
            const workspaces = await prisma.workspace.findMany({
                where: {
                    ownerId: userId,
                    isPersonal: false,
                },
                include: {
                    workspaceProjects: {
                        include: SIDEBAR_PROJECT_INCLUDE,
                        orderBy: { order: 'asc' },
                    },
                },
                orderBy: { order: 'asc' },
            });

            // Build unified list
            const items: SidebarItem[] = [];

            for (const wp of topLevelProjects) {
                const project = wp.project;
                items.push({
                    type: 'project',
                    order: wp.order,
                    workspaceProjectId: wp.id,
                    project: {
                        ...project,
                        owners: project.memberships
                            .filter((m: any) => m.role === 'OWNER')
                            .map((m: any) => m.user),
                        members: project.memberships
                            .filter((m: any) => m.role !== 'OWNER')
                            .map((m: any) => m.user),
                        memberships: undefined,
                    },
                    isShared: project.createdById !== userId,
                });
            }

            for (const ws of workspaces) {
                items.push({
                    type: 'workspace',
                    order: ws.order,
                    workspace: {
                        id: ws.id,
                        name: ws.name,
                        description: ws.description,
                        createdAt: ws.createdAt,
                        updatedAt: ws.updatedAt,
                        projects: ws.workspaceProjects.map((wp: any) => ({
                            order: wp.order,
                            workspaceProjectId: wp.id,
                            project: {
                                ...wp.project,
                                owners: wp.project.memberships
                                    .filter((m: any) => m.role === 'OWNER')
                                    .map((m: any) => m.user),
                                members: wp.project.memberships
                                    .filter((m: any) => m.role !== 'OWNER')
                                    .map((m: any) => m.user),
                                memberships: undefined,
                            },
                            isShared: wp.project.createdById !== userId,
                        })),
                    },
                });
            }

            // Sort by order
            items.sort((a, b) => a.order - b.order);

            logger.info('Retrieved sidebar items', {
                userId,
                topLevelProjects: topLevelProjects.length,
                workspaces: workspaces.length,
            });

            return items;
        }
        catch (error) {
            logger.error('Error getting sidebar items', { error, userId });
            throw error;
        }
    }

    /**
     * Batch reorder top-level sidebar items.
     * Updates workspace.order for workspace items and
     * WorkspaceProject.order for top-level project items.
     */
    static async reorderTopLevel(
        userId: string,
        items: { type: string; id: string; order: number }[],
    ): Promise<void> {
        try {
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                for (const item of items) {
                    if (item.type === 'workspace') {
                        await tx.workspace.update({
                            where: { id: item.id },
                            data: { order: item.order },
                        });
                    }
                    else if (item.type === 'project') {
                        // id is the workspaceProjectId
                        await tx.workspaceProject.update({
                            where: { id: item.id },
                            data: { order: item.order },
                        });
                    }
                }
            });

            logger.info('Reordered top-level sidebar items', {
                userId,
                count: items.length,
            });
        }
        catch (error) {
            logger.error('Error reordering sidebar items', { error, userId });
            throw error;
        }
    }

    /**
     * Batch reorder projects within a workspace.
     */
    static async reorderWorkspaceProjects(
        workspaceId: string,
        projects: { projectId: string; order: number }[],
    ): Promise<void> {
        try {
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                for (const p of projects) {
                    await tx.workspaceProject.update({
                        where: {
                            workspaceId_projectId: {
                                workspaceId,
                                projectId: p.projectId,
                            },
                        },
                        data: { order: p.order },
                    });
                }
            });

            logger.info('Reordered workspace projects', {
                workspaceId,
                count: projects.length,
            });
        }
        catch (error) {
            logger.error('Error reordering workspace projects', {
                error,
                workspaceId,
            });
            throw error;
        }
    }

    /**
     * Move a project between containers.
     * sourceWorkspaceId=null means top-level (personal workspace).
     * targetWorkspaceId=null means top-level (personal workspace).
     */
    static async moveProject(
        userId: string,
        projectId: string,
        sourceWorkspaceId: string | null,
        targetWorkspaceId: string | null,
        targetOrder: number,
    ): Promise<void> {
        try {
            const personalWs = await this.ensurePersonalWorkspace(userId);
            const resolvedSource = sourceWorkspaceId ?? personalWs.id;
            const resolvedTarget = targetWorkspaceId ?? personalWs.id;

            if (resolvedSource === resolvedTarget) {
                // Same container — just reorder
                await prisma.workspaceProject.update({
                    where: {
                        workspaceId_projectId: {
                            workspaceId: resolvedSource,
                            projectId,
                        },
                    },
                    data: { order: targetOrder },
                });
                return;
            }

            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                // Remove from source
                await tx.workspaceProject.delete({
                    where: {
                        workspaceId_projectId: {
                            workspaceId: resolvedSource,
                            projectId,
                        },
                    },
                });

                // Add to target
                await tx.workspaceProject.create({
                    data: {
                        workspaceId: resolvedTarget,
                        projectId,
                        order: targetOrder,
                    },
                });
            });

            logger.info('Moved project between containers', {
                userId,
                projectId,
                from: sourceWorkspaceId ?? 'top-level',
                to: targetWorkspaceId ?? 'top-level',
                order: targetOrder,
            });
        }
        catch (error) {
            logger.error('Error moving project', {
                error,
                userId,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Auto-bookmark a project to a user's personal workspace.
     * Called when a user is added as a project member.
     */
    static async autoBookmarkProject(
        userId: string,
        projectId: string,
    ): Promise<void> {
        try {
            const personalWs = await this.ensurePersonalWorkspace(userId);

            // Check if already bookmarked anywhere for this user
            const existingInAnyWs = await prisma.workspaceProject.findFirst({
                where: {
                    projectId,
                    workspace: { ownerId: userId },
                },
            });

            if (existingInAnyWs) {
                // Already in one of user's workspaces — no auto-bookmark needed
                return;
            }

            const newOrder = await getNextOrderValue(prisma.workspaceProject, {
                workspaceId: personalWs.id,
            });

            await prisma.workspaceProject.create({
                data: {
                    workspaceId: personalWs.id,
                    projectId,
                    order: newOrder,
                },
            });

            logger.info('Auto-bookmarked project for user', {
                userId,
                projectId,
            });
        }
        catch (error) {
            logger.error('Error auto-bookmarking project', {
                error,
                userId,
                projectId,
            });
            // Non-critical — don't throw, just log
        }
    }

    /**
     * Remove a project from all of a user's workspaces.
     * Called when a user is removed as a project member.
     */
    static async removeProjectFromAllUserWorkspaces(
        userId: string,
        projectId: string,
    ): Promise<void> {
        try {
            // Find all workspace project entries for this user's workspaces
            const userWorkspaceIds = await prisma.workspace.findMany({
                where: { ownerId: userId },
                select: { id: true },
            });

            if (userWorkspaceIds.length === 0) return;

            await prisma.workspaceProject.deleteMany({
                where: {
                    projectId,
                    workspaceId: {
                        in: userWorkspaceIds.map((w) => w.id),
                    },
                },
            });

            logger.info('Removed project from all user workspaces', {
                userId,
                projectId,
            });
        }
        catch (error) {
            logger.error('Error removing project from user workspaces', {
                error,
                userId,
                projectId,
            });
            // Non-critical — don't throw, just log
        }
    }
}
