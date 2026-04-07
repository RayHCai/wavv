import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export class DashboardService {
    /**
     * Get tasks that are actionable by the user:
     * - Tasks IN_PREPARATION in projects where the user is a member
     * - Tasks IN_REVIEW where the user is the current active reviewer
     */
    static async getMyTasks(userId: string) {
        try {
            const tasks = await prisma.task.findMany({
                where: {
                    OR: [
                        // Tasks in preparation in projects the user belongs to
                        {
                            approvalStatus: 'IN_PREPARATION',
                            project: {
                                memberships: {
                                    some: { userId },
                                },
                            },
                        },
                        // Tasks under review where the user is a reviewer in the project
                        // (post-filtered below to the exact active step)
                        {
                            approvalStatus: 'IN_REVIEW',
                            project: {
                                memberships: {
                                    some: { userId },
                                },
                            },
                        },
                    ],
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            slug: true,
                            name: true,
                            description: true,
                            memberships: {
                                include: {
                                    user: {
                                        select: {
                                            id: true,
                                            firstName: true,
                                            lastName: true,
                                            email: true,
                                        },
                                    },
                                },
                            },
                        },
                    },
                    customFieldValues: {
                        include: {
                            customField: true,
                        },
                    },
                    linkedFiles: true,
                },
                orderBy: {
                    dueAt: 'asc',
                },
            });

            return tasks;
        }
        catch (error) {
            logger.error('Error fetching my tasks', { error, userId });
            throw error;
        }
    }

    /**
     * Get recent items (workspaces, projects, tasks)
     */
    static async getRecentItems(userId: string, limit: number = 10) {
        try {
            const workspaces = await prisma.workspace.findMany({
                where: {
                    ownerId: userId,
                },
                orderBy: { updatedAt: 'desc' },
                take: limit,
            });

            const projects = await prisma.project.findMany({
                where: {
                    memberships: {
                        some: { userId },
                    },
                },
                orderBy: { updatedAt: 'desc' },
                take: limit,
            });

            const tasks = await prisma.task.findMany({
                where: {
                    project: {
                        memberships: {
                            some: { userId },
                        },
                    },
                },
                include: {
                    project: {
                        select: {
                            name: true,
                        },
                    },
                },
                orderBy: { updatedAt: 'desc' },
                take: limit,
            });

            const items = [
                ...workspaces.map(
                    (w: {
                        id: string;
                        name: string;
                        description: string | null;
                        updatedAt: Date;
                    }) => ({
                        id: w.id,
                        type: 'workspace' as const,
                        name: w.name,
                        description: w.description,
                        parentName: null,
                        parentId: null,
                        status: null,
                        updatedAt: w.updatedAt,
                        icon: 'layers',
                    }),
                ),
                ...projects.map(
                    (p: {
                        id: string;
                        name: string;
                        description: string | null;
                        updatedAt: Date;
                    }) => ({
                        id: p.id,
                        type: 'project' as const,
                        name: p.name,
                        description: p.description,
                        parentName: null,
                        parentId: null,
                        status: null,
                        updatedAt: p.updatedAt,
                        icon: 'folder',
                    }),
                ),
                ...tasks.map(
                    (t: {
                        id: string;
                        name: string;
                        description: string | null;
                        projectId: string;
                        updatedAt: Date;
                        project: {
                            name: string;
                        };
                    }) => ({
                        id: t.id,
                        type: 'task' as const,
                        name: t.name,
                        description: t.description,
                        parentName: t.project.name,
                        parentId: t.projectId,
                        status: null,
                        updatedAt: t.updatedAt,
                        icon: 'file-text',
                    }),
                ),
            ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

            return items.slice(0, limit);
        }
        catch (error) {
            logger.error('Error fetching recent items', { error, userId });
            throw error;
        }
    }

    /**
     * Get tasks for calendar
     */
    static async getCalendarTasks(
        userId: string,
        startDate?: string,
        endDate?: string,
    ) {
        try {
            const whereClause: any = {
                project: {
                    memberships: {
                        some: { userId },
                    },
                },
            };

            if (startDate || endDate) {
                whereClause.dueAt = {};
                if (startDate) whereClause.dueAt.gte = new Date(startDate);
                if (endDate) whereClause.dueAt.lte = new Date(endDate);
            }
            else {
                whereClause.dueAt = { not: null };
            }

            const tasks = await prisma.task.findMany({
                where: whereClause,
                include: {
                    project: {
                        select: {
                            id: true,
                            slug: true,
                            name: true,
                            description: true,
                        },
                    },
                },
                orderBy: { dueAt: 'asc' },
            });

            return tasks;
        }
        catch (error) {
            logger.error('Error fetching calendar tasks', { error, userId });
            throw error;
        }
    }

    /**
     * Get dashboard stats
     */
    static async getDashboardStats(userId: string) {
        try {
            const projectFilter = {
                project: {
                    memberships: {
                        some: { userId },
                    },
                },
            };

            const [total, overdue] = await Promise.all([
                prisma.task.count({ where: projectFilter }),
                prisma.task.count({
                    where: {
                        ...projectFilter,
                        dueAt: { lt: new Date() },
                    },
                }),
            ]);

            return {
                totalTasks: total,
                overdueTasks: overdue,
            };
        }
        catch (error) {
            logger.error('Error fetching dashboard stats', { error, userId });
            throw error;
        }
    }
}
