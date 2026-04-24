import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

const MY_TASKS_INCLUDE = {
    project: {
        select: {
            id: true,
            slug: true,
            name: true,
            description: true,
        },
    },
    customFieldValues: {
        include: {
            customField: true,
        },
    },
    linkedFiles: true,
} as const;

export class DashboardService {
    /**
     * Get tasks assigned to the current user via USER-type custom fields.
     * For reviewer-role fields, only includes tasks whose current approval
     * step points to that field's stage.
     */
    static async getMyTasks(userId: string) {
        try {
            // 1. Find all custom-field-value rows where this user is referenced
            const matches = await prisma.customFieldValue.findMany({
                where: {
                    value: userId,
                    customField: { dataType: 'USER' },
                    task: { approvalStatus: { not: 'COMPLETED' } },
                },
                select: {
                    taskId: true,
                    customFieldId: true,
                    task: {
                        select: {
                            id: true,
                            approvalStatus: true,
                            currentStepIndex: true,
                            projectId: true,
                        },
                    },
                },
            });

            if (matches.length === 0) return [];

            // 2. Determine which of those custom fields are REVIEWER steps
            const cfIds = [...new Set(matches.map((m) => m.customFieldId))];
            const reviewerSteps = await prisma.approvalWorkflowStep.findMany({
                where: {
                    customFieldId: { in: cfIds },
                    type: 'REVIEWER',
                },
                select: { customFieldId: true, projectId: true },
            });
            const reviewerCfIds = new Set(
                reviewerSteps.map((s) => s.customFieldId),
            );

            // 3. For projects that have reviewer matches, fetch the full ordered
            //    reviewer-step list so we can map step → currentStepIndex
            const reviewerProjectIds = [
                ...new Set(reviewerSteps.map((s) => s.projectId)),
            ];
            const allReviewerSteps = reviewerProjectIds.length
                ? await prisma.approvalWorkflowStep.findMany({
                    where: {
                        projectId: { in: reviewerProjectIds },
                        type: 'REVIEWER',
                    },
                    select: { customFieldId: true, projectId: true },
                    orderBy: { order: 'asc' },
                })
                : [];

            // projectId → ordered list of customFieldIds
            const projectStepMap = new Map<string, string[]>();
            for (const step of allReviewerSteps) {
                let list = projectStepMap.get(step.projectId);
                if (!list) {
                    list = [];
                    projectStepMap.set(step.projectId, list);
                }
                list.push(step.customFieldId);
            }

            // 4. Decide which tasks qualify
            const validTaskIds = new Set<string>();

            for (const match of matches) {
                if (validTaskIds.has(match.taskId)) continue;

                if (!reviewerCfIds.has(match.customFieldId)) {
                    // Preparer or plain user field — always include
                    validTaskIds.add(match.taskId);
                    continue;
                }

                // Reviewer field — task must be IN_REVIEW at this step
                if (match.task.approvalStatus !== 'IN_REVIEW') continue;

                const steps = projectStepMap.get(match.task.projectId) ?? [];
                const idx = steps.indexOf(match.customFieldId); // 0-based
                if (idx >= 0 && match.task.currentStepIndex === idx + 1) {
                    validTaskIds.add(match.taskId);
                }
            }

            if (validTaskIds.size === 0) return [];

            // 5. Fetch full task objects
            return prisma.task.findMany({
                where: { id: { in: [...validTaskIds] } },
                include: MY_TASKS_INCLUDE,
                orderBy: { dueAt: 'asc' },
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
