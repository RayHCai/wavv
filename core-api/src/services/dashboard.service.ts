import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export class DashboardService {
    /**
     * Get tasks that are actionable by the user:
     * - Tasks IN_PREPARATION in projects where the user is a member or owner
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
                                OR: [
                                    { owners: { some: { id: userId } } },
                                    { members: { some: { id: userId } } },
                                ],
                            },
                        },
                        // Tasks under review where the user is a reviewer in the project
                        // (post-filtered below to the exact active step)
                        {
                            approvalStatus: 'IN_REVIEW',
                            project: {
                                approvalWorkflowSteps: {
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
                            name: true,
                            description: true,
                            workspace: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
                            owners: {
                                select: {
                                    id: true,
                                    firstName: true,
                                    lastName: true,
                                    email: true,
                                },
                            },
                            members: {
                                select: {
                                    id: true,
                                    firstName: true,
                                    lastName: true,
                                    email: true,
                                },
                            },
                            approvalWorkflowSteps: {
                                select: {
                                    order: true,
                                    userId: true,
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

            // For IN_REVIEW tasks, only keep those where the user is the *active* reviewer
            // (step.order === currentReviewerIndex - 1)
            return tasks.filter((task) => {
                if (task.approvalStatus === 'IN_PREPARATION') return true;
                if (task.approvalStatus === 'IN_REVIEW') {
                    return task.project.approvalWorkflowSteps.some(
                        (s) =>
                            s.userId === userId &&
                            s.order === task.currentReviewerIndex - 1,
                    );
                }
                return false;
            });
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
            // Fetch recent workspaces
            const workspaces = await prisma.workspace.findMany({
                where: {
                    OR: [
                        { owners: { some: { id: userId } } },
                        { members: { some: { id: userId } } },
                    ],
                },
                orderBy: { updatedAt: 'desc' },
                take: limit,
            });

            // Fetch recent projects
            const projects = await prisma.project.findMany({
                where: {
                    OR: [
                        { owners: { some: { id: userId } } },
                        { members: { some: { id: userId } } },
                    ],
                },
                include: {
                    workspace: { select: { id: true, name: true } },
                },
                orderBy: { updatedAt: 'desc' },
                take: limit,
            });

            // Fetch recent tasks
            const tasks = await prisma.task.findMany({
                where: {
                    project: {
                        OR: [
                            { owners: { some: { id: userId } } },
                            { members: { some: { id: userId } } },
                        ],
                    },
                },
                include: {
                    project: {
                        include: {
                            workspace: { select: { id: true, name: true } },
                        },
                    },
                },
                orderBy: { updatedAt: 'desc' },
                take: limit,
            });

            // Combine and sort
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
                        workspaceName: w.name,
                        workspaceId: w.id,
                        status: null,
                        updatedAt: w.updatedAt,
                        icon: 'layers', // Frontend handles icons based on type, but passing helper if needed
                    }),
                ),
                ...projects.map(
                    (p: {
                        id: string;
                        name: string;
                        description: string | null;
                        workspaceId: string | null;
                        updatedAt: Date;
                        workspace: { name: string } | null;
                    }) => ({
                        id: p.id,
                        type: 'project' as const,
                        name: p.name,
                        description: p.description,
                        parentName: p.workspace?.name || null,
                        parentId: p.workspaceId,
                        workspaceName: p.workspace?.name || '',
                        workspaceId: p.workspaceId || '',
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
                            workspace: { id: string; name: string } | null;
                        };
                    }) => ({
                        id: t.id,
                        type: 'task' as const,
                        name: t.name,
                        description: t.description,
                        parentName: t.project.name,
                        parentId: t.projectId,
                        workspaceName: t.project.workspace?.name || '',
                        workspaceId: t.project.workspace?.id || '',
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
                    OR: [
                        { owners: { some: { id: userId } } },
                        { members: { some: { id: userId } } },
                    ],
                },
            };

            if (startDate || endDate) {
                whereClause.dueAt = {};
                if (startDate) whereClause.dueAt.gte = new Date(startDate);
                if (endDate) whereClause.dueAt.lte = new Date(endDate);
            }
            else {
                // If no date range, maybe just return tasks with due date?
                // Frontend seems to optionalize it.
                whereClause.dueAt = { not: null };
            }

            const tasks = await prisma.task.findMany({
                where: whereClause,
                include: {
                    project: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            workspace: {
                                select: {
                                    id: true,
                                    name: true,
                                },
                            },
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
                    OR: [
                        { owners: { some: { id: userId } } },
                        { members: { some: { id: userId } } },
                    ],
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
