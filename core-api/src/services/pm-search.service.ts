import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { getFullName } from '@/utils/controller-helpers';

// ── Types ───────────────────────────────────────────────────────────────

interface SearchResultRow {
    entity_type: string;
    entity_id: string;
    title: string;
    snippet: string;
    rank: number;
    project_id: string;
    project_name: string;
    metadata: Record<string, unknown>;
}

export type PmEntityType = 'project' | 'task' | 'comment' | 'task_comments';

// ── Service ─────────────────────────────────────────────────────────────

export class PmSearchService {
    /**
     * Full-text search across projects, tasks, and comments using the
     * database-level `search_pm` function (tsvector + ts_rank).
     */
    static async search(params: {
        query: string;
        organizationId: string;
        entityType?: 'project' | 'task' | 'comment';
        projectId?: string;
        limit?: number;
    }) {
        const {
            query,
            organizationId,
            entityType = null,
            projectId = null,
            limit = 20,
        } = params;

        try {
            const results = await prisma.$queryRaw<SearchResultRow[]>`
                SELECT * FROM search_pm(
                    ${query}::text,
                    ${organizationId}::text,
                    ${entityType}::text,
                    ${projectId}::text,
                    ${limit}::int
                )
            `;

            return { query, results };
        }
        catch (error) {
            logger.error('PM search failed', {
                error,
                query,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Focused fetch: polymorphic get by entity type + ID.
     * Returns lean, agent-friendly JSON with resolved human-readable fields.
     */
    static async getEntity(params: {
        entityType: PmEntityType;
        entityId: string;
        organizationId: string;
    }) {
        const { entityType, entityId, organizationId } = params;

        switch (entityType) {
        case 'project':
            return this.getProject(entityId, organizationId);
        case 'task':
            return this.getTask(entityId, organizationId);
        case 'comment':
            return this.getComment(entityId, organizationId);
        case 'task_comments':
            return this.getTaskComments(entityId, organizationId);
        default:
            throw new Error(
                `Unknown entity type: ${entityType}. Expected project, task, comment, or task_comments.`,
            );
        }
    }

    // ── Private focused-fetch helpers ────────────────────────────────────

    private static async getProject(projectId: string, organizationId: string) {
        const project = await prisma.project.findFirst({
            where: { id: projectId, organizationId },
            select: {
                id: true,
                name: true,
                description: true,
                isArchived: true,
                isLocked: true,
                sections: {
                    select: { id: true, name: true, color: true },
                    orderBy: { order: 'asc' },
                },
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
                customFields: {
                    select: {
                        id: true,
                        name: true,
                        dataType: true,
                        required: true,
                        customOptions: true,
                    },
                    orderBy: { order: 'asc' },
                },
                _count: { select: { tasks: true } },
            },
        });

        if (!project) return null;

        return {
            entityType: 'project' as const,
            id: project.id,
            name: project.name,
            description: project.description,
            isArchived: project.isArchived,
            isLocked: project.isLocked,
            taskCount: project._count.tasks,
            sections: project.sections,
            members: project.memberships.map((m) => ({
                name: getFullName(m.user),
                email: m.user.email,
                role: m.role,
            })),
            customFields: project.customFields.map((cf) => ({
                name: cf.name,
                dataType: cf.dataType,
                required: cf.required,
                options: cf.customOptions,
            })),
        };
    }

    private static async getTask(taskId: string, organizationId: string) {
        const task = await prisma.task.findFirst({
            where: {
                id: taskId,
                project: { organizationId },
            },
            select: {
                id: true,
                name: true,
                description: true,
                taskNumber: true,
                dueAt: true,
                approvalStatus: true,
                createdAt: true,
                updatedAt: true,
                project: { select: { id: true, name: true } },
                section: { select: { name: true } },
                createdBy: {
                    select: { firstName: true, lastName: true },
                },
                linkedFiles: {
                    select: {
                        id: true,
                        originalName: true,
                        mimeType: true,
                    },
                },
                customFieldValues: {
                    include: {
                        customField: {
                            select: {
                                name: true,
                                dataType: true,
                                multiple: true,
                            },
                        },
                    },
                },
                _count: { select: { comments: true } },
            },
        });

        if (!task) return null;

        // Resolve custom field values to human-readable { name: value }
        const customFields = await this.resolveCustomFields(
            task.customFieldValues,
        );

        return {
            entityType: 'task' as const,
            id: task.id,
            name: task.name,
            description: task.description,
            taskNumber: task.taskNumber,
            projectId: task.project.id,
            projectName: task.project.name,
            sectionName: task.section?.name ?? null,
            dueAt: task.dueAt?.toISOString() ?? null,
            approvalStatus: task.approvalStatus,
            customFields,
            linkedFiles: task.linkedFiles.map((f) => ({
                id: f.id,
                name: f.originalName,
                mimeType: f.mimeType,
            })),
            commentCount: task._count.comments,
            createdBy: getFullName(task.createdBy),
            createdAt: task.createdAt.toISOString(),
            updatedAt: task.updatedAt.toISOString(),
        };
    }

    private static async getComment(commentId: string, organizationId: string) {
        const comment = await prisma.taskComment.findFirst({
            where: {
                id: commentId,
                parentTask: { project: { organizationId } },
            },
            select: {
                id: true,
                comment: true,
                resolved: true,
                createdAt: true,
                createdBy: {
                    select: { firstName: true, lastName: true },
                },
                parentTask: {
                    select: {
                        id: true,
                        name: true,
                        project: { select: { id: true, name: true } },
                    },
                },
                replies: {
                    select: {
                        id: true,
                        comment: true,
                        createdAt: true,
                        createdBy: {
                            select: { firstName: true, lastName: true },
                        },
                    },
                    orderBy: { createdAt: 'asc' },
                },
            },
        });

        if (!comment) return null;

        return {
            entityType: 'comment' as const,
            id: comment.id,
            comment: comment.comment,
            resolved: comment.resolved,
            taskId: comment.parentTask.id,
            taskName: comment.parentTask.name,
            projectId: comment.parentTask.project.id,
            projectName: comment.parentTask.project.name,
            createdBy: getFullName(comment.createdBy),
            createdAt: comment.createdAt.toISOString(),
            replies: comment.replies.map((r) => ({
                id: r.id,
                comment: r.comment,
                createdBy: getFullName(r.createdBy),
                createdAt: r.createdAt.toISOString(),
            })),
        };
    }

    private static async getTaskComments(
        taskId: string,
        organizationId: string,
    ) {
        const task = await prisma.task.findFirst({
            where: {
                id: taskId,
                project: { organizationId },
            },
            select: {
                id: true,
                name: true,
                project: { select: { id: true, name: true } },
            },
        });

        if (!task) return null;

        const comments = await prisma.taskComment.findMany({
            where: {
                parentTaskId: taskId,
                parentCommentId: null, // top-level only
            },
            select: {
                id: true,
                comment: true,
                resolved: true,
                createdAt: true,
                createdBy: {
                    select: { firstName: true, lastName: true },
                },
                _count: { select: { replies: true } },
            },
            orderBy: { createdAt: 'asc' },
        });

        return {
            entityType: 'task_comments' as const,
            taskId: task.id,
            taskName: task.name,
            projectId: task.project.id,
            projectName: task.project.name,
            comments: comments.map((c) => ({
                id: c.id,
                comment: c.comment,
                resolved: c.resolved,
                createdBy: getFullName(c.createdBy),
                createdAt: c.createdAt.toISOString(),
                replyCount: c._count.replies,
            })),
        };
    }

    // ── Custom field resolution ──────────────────────────────────────────

    /**
     * Resolve custom field values to { fieldName: displayValue } map.
     * For USER-type fields, batch-fetches user names.
     */
    private static async resolveCustomFields(
        values: {
            value: string;
            customField: {
                name: string;
                dataType: string;
                multiple: boolean;
            };
        }[],
    ): Promise<Record<string, string | string[]>> {
        if (values.length === 0) return {};

        // Collect USER-type value IDs for batch resolution
        const userIds = new Set<string>();
        for (const v of values) {
            if (v.customField.dataType === 'USER') {
                userIds.add(v.value);
            }
        }

        // Batch fetch user names
        let userNameMap: Record<string, string> = {};
        if (userIds.size > 0) {
            const users = await prisma.user.findMany({
                where: { id: { in: [...userIds] } },
                select: { id: true, firstName: true, lastName: true },
            });
            userNameMap = Object.fromEntries(
                users.map((u) => [u.id, getFullName(u)]),
            );
        }

        // Group values by field name
        const grouped: Record<string, string[]> = {};
        for (const v of values) {
            const name = v.customField.name;
            const display =
                v.customField.dataType === 'USER'
                    ? (userNameMap[v.value] ?? v.value)
                    : v.value;
            if (!grouped[name]) grouped[name] = [];
            grouped[name].push(display);
        }

        // Flatten single-value fields
        const result: Record<string, string | string[]> = {};
        for (const [name, vals] of Object.entries(grouped)) {
            const field = values.find((v) => v.customField.name === name);
            result[name] =
                field?.customField.multiple || vals.length > 1 ? vals : vals[0];
        }

        return result;
    }
}
