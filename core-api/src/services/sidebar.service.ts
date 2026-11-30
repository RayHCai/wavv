import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { MEMBERSHIP_USER_SELECT } from '@/utils/prisma-includes';
import { getNextOrderValue } from '@/utils/order-helpers';

export interface SidebarProjectItem {
    type: 'project';
    order: number;
    membershipId: string;
    project: any;
    isShared: boolean;
}

export type SidebarItem = SidebarProjectItem;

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
     * Get flat sidebar items for a user — all projects they're a member of,
     * ordered by ProjectMembership.order.
     */
    static async getSidebarItems(userId: string): Promise<SidebarItem[]> {
        try {
            const memberships = await prisma.projectMembership.findMany({
                where: { userId },
                include: SIDEBAR_PROJECT_INCLUDE,
                orderBy: { order: 'asc' },
            });

            const items: SidebarItem[] = memberships.map((m) => {
                const project = m.project;
                return {
                    type: 'project',
                    order: m.order,
                    membershipId: m.id,
                    project: {
                        ...project,
                        owners: project.memberships
                            .filter((pm: any) => pm.role === 'OWNER')
                            .map((pm: any) => pm.user),
                        members: project.memberships
                            .filter((pm: any) => pm.role !== 'OWNER')
                            .map((pm: any) => pm.user),
                        memberships: undefined,
                    },
                    isShared: project.createdById !== userId,
                };
            });

            logger.info('Retrieved sidebar items', {
                userId,
                count: items.length,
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
     * Each item id is a ProjectMembership.id.
     */
    static async reorderTopLevel(
        userId: string,
        items: { id: string; order: number }[],
    ): Promise<void> {
        try {
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                for (const item of items) {
                    await tx.projectMembership.update({
                        where: { id: item.id },
                        data: { order: item.order },
                    });
                }
            });

            logger.info('Reordered sidebar items', {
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
     * Set order on a user's project membership after being added to a project.
     * Called after membership creation to place the project at the end of the sidebar.
     */
    static async autoBookmarkProject(
        userId: string,
        projectId: string,
    ): Promise<void> {
        try {
            const membership = await prisma.projectMembership.findUnique({
                where: { userId_projectId: { userId, projectId } },
            });

            if (!membership) return;

            const newOrder = await getNextOrderValue(prisma.projectMembership, {
                userId,
            });

            await prisma.projectMembership.update({
                where: { id: membership.id },
                data: { order: newOrder },
            });

            logger.info('Auto-ordered project membership for user', {
                userId,
                projectId,
            });
        }
        catch (error) {
            logger.error('Error auto-ordering project membership', {
                error,
                userId,
                projectId,
            });
            // Non-critical — don't throw, just log
        }
    }

    /**
     * No-op: project removal from sidebar is handled by ProjectMembership deletion.
     * Kept for call-site compatibility during transition.
     */
    static async removeProjectFromAllUserWorkspaces(
        _userId: string,
        _projectId: string,
    ): Promise<void> {
        // Memberships are deleted when a user is removed from a project,
        // so no additional sidebar cleanup is needed.
    }
}
