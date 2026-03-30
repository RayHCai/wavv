import { Prisma, ApprovalStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { generateSlug } from '@/utils/slug';
import { ActionService } from './action.service';
import {
    computeChanges,
    computeCreateChanges,
    computeDeleteChanges,
} from '@/utils/action-helpers';
import { ActorContext } from '@/types';

export interface CreateTaskParams {
    name: string;
    description?: string;
    projectId: string;
    createdById: string;
    dueAt?: Date;
    customFields?: Record<string, string>;
    sectionId?: string;
}

export interface UpdateTaskParams {
    name?: string;
    description?: string;
    dueAt?: Date | null;
    customFields?: Record<string, string>;
    sectionId?: string | null;
}

/**
 * Shared Prisma include block for task queries.
 */
const TASK_INCLUDE = {
    project: {
        select: {
            id: true,
            description: true,
        },
    },
    section: {
        select: {
            id: true,
            name: true,
        },
    },
    linkedFiles: {
        select: {
            id: true,
            filename: true,
            originalName: true,
            filesize: true,
            mimeType: true,
        },
    },
    customFieldValues: {
        include: {
            customField: {
                select: {
                    id: true,
                    name: true,
                    dataType: true,
                    required: true,
                    order: true,
                    customOptions: true,
                },
            },
        },
    },
} as const;

export class TaskService {
    /**
     * Create a new task
     */
    static async createTask(params: CreateTaskParams) {
        try {
            const task = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Atomically claim the next task number for this project
                    const updatedProject = await tx.project.update({
                        where: { id: params.projectId },
                        data: { nextTaskNumber: { increment: 1 } },
                        select: { nextTaskNumber: true },
                    });
                    const taskNumber = updatedProject.nextTaskNumber - 1;

                    const taskData: any = {
                        name: params.name,
                        slug: generateSlug(params.name),
                        description: params.description,
                        dueAt: params.dueAt,
                        taskNumber,
                        approvalStatus: ApprovalStatus.IN_PREPARATION,
                        project: {
                            connect: { id: params.projectId },
                        },
                        createdBy: {
                            connect: { id: params.createdById },
                        },
                        ...(params.sectionId && {
                            section: { connect: { id: params.sectionId } },
                        }),
                    };

                    if (
                        params.customFields &&
                        Object.keys(params.customFields).length > 0
                    ) {
                        taskData.customFieldValues = {
                            create: Object.entries(params.customFields).map(
                                ([customFieldId, value]) => ({
                                    value: value,
                                    customField: {
                                        connect: { id: customFieldId },
                                    },
                                }),
                            ),
                        };
                    }

                    const newTask = await tx.task.create({
                        data: taskData,
                        include: TASK_INCLUDE,
                    });

                    // Resolve organizationId from project
                    const project = await tx.project.findUnique({
                        where: { id: params.projectId },
                        select: { organizationId: true },
                    });

                    if (project) {
                        await ActionService.createAction(
                            {
                                type: 'CREATED',
                                entityType: 'TASK',
                                entityId: newTask.id,
                                changes: computeCreateChanges(newTask, [
                                    'name',
                                    'description',
                                    'dueAt',
                                ]),
                                userId: params.createdById,
                                organizationId: project.organizationId,
                            },
                            tx,
                        );
                    }

                    return newTask;
                },
            );

            logger.info('Created new task', {
                taskId: task.id,
                projectId: params.projectId,
                createdById: params.createdById,
                name: params.name,
                customFieldsCount: params.customFields
                    ? Object.keys(params.customFields).length
                    : 0,
            });

            return task;
        }
        catch (error) {
            logger.error('Error creating task', {
                error,
                projectId: params.projectId,
                name: params.name,
            });
            throw error;
        }
    }

    /**
     * Get a task by ID
     */
    static async getTaskById(taskId: string) {
        try {
            const task = await prisma.task.findUnique({
                where: { id: taskId },
                include: TASK_INCLUDE,
            });

            return task;
        }
        catch (error) {
            logger.error('Error fetching task', { error, taskId });
            throw error;
        }
    }

    /**
     * Get all tasks for a project
     */
    static async getTasksByProject(projectId: string) {
        try {
            const tasks = await prisma.task.findMany({
                where: { projectId },
                include: TASK_INCLUDE,
                orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
            });

            return tasks;
        }
        catch (error) {
            logger.error('Error fetching tasks by project', {
                error,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Bulk reorder tasks within a project
     */
    static async reorderTasks(orders: Array<{ id: string; order: number }>) {
        try {
            await prisma.$transaction(
                orders.map(({ id, order }) =>
                    prisma.task.update({ where: { id }, data: { order } }),
                ),
            );
            logger.info('Reordered tasks', { count: orders.length });
        }
        catch (error) {
            logger.error('Error reordering tasks', { error });
            throw error;
        }
    }

    /**
     * Update a task
     */
    static async updateTask(
        taskId: string,
        params: UpdateTaskParams,
        actor?: ActorContext,
    ) {
        try {
            const task = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    // Fetch previous state for diff
                    const previousTask = await tx.task.findUnique({
                        where: { id: taskId },
                        select: {
                            name: true,
                            description: true,
                            dueAt: true,
                            projectId: true,
                            approvalStatus: true,
                            customFieldValues: {
                                include: {
                                    customField: {
                                        select: { id: true, name: true },
                                    },
                                },
                            },
                        },
                    });

                    if (!previousTask) {
                        throw new Error('Task not found');
                    }

                    // Block edits to tasks that are in review or completed
                    if (
                        previousTask.approvalStatus === 'IN_REVIEW' ||
                        previousTask.approvalStatus === 'COMPLETED'
                    ) {
                        throw new Error(
                            'Cannot edit a task that is in review or has been approved',
                        );
                    }

                    const data: any = {
                        name: params.name,
                        description: params.description,
                    };

                    if (params.dueAt !== undefined) {
                        data.dueAt = params.dueAt;
                    }

                    if (params.sectionId !== undefined) {
                        data.sectionId = params.sectionId ?? null;
                    }

                    if (params.customFields) {
                        const fieldIds = Object.keys(params.customFields);
                        await tx.customFieldValue.deleteMany({
                            where: {
                                taskId,
                                customFieldId: { in: fieldIds },
                            },
                        });
                        data.customFieldValues = {
                            create: Object.entries(params.customFields)
                                .filter(
                                    ([, v]) => v !== null && v !== undefined,
                                )
                                .map(([customFieldId, value]) => ({
                                    value: String(value),
                                    customField: {
                                        connect: { id: customFieldId },
                                    },
                                })),
                        };
                    }

                    const updatedTask = await tx.task.update({
                        where: { id: taskId },
                        data,
                        include: TASK_INCLUDE,
                    });

                    // Record action
                    if (actor) {
                        const changes: Record<string, { from: any; to: any }> =
                            {};

                        // Track scalar field changes
                        const scalarChanges = computeChanges(
                            previousTask,
                            {
                                name: params.name,
                                description: params.description,
                                dueAt: params.dueAt,
                            },
                            ['name', 'description', 'dueAt'],
                        );
                        if (scalarChanges) {
                            Object.assign(changes, scalarChanges);
                        }

                        // Track custom field changes
                        if (params.customFields) {
                            const oldCfMap: Record<
                                string,
                                { value: string; name: string }
                            > = {};
                            for (const cfv of previousTask.customFieldValues) {
                                oldCfMap[cfv.customField.id] = {
                                    value: cfv.value,
                                    name: cfv.customField.name,
                                };
                            }

                            for (const [
                                customFieldId,
                                newValue,
                            ] of Object.entries(params.customFields)) {
                                const old = oldCfMap[customFieldId];
                                const oldValue = old?.value ?? null;
                                const fieldName = old?.name ?? customFieldId;
                                if (oldValue !== newValue) {
                                    changes[`customField:${fieldName}`] = {
                                        from: oldValue,
                                        to: newValue,
                                    };
                                }
                            }
                        }

                        if (Object.keys(changes).length > 0) {
                            await ActionService.createAction(
                                {
                                    type: 'UPDATED',
                                    entityType: 'TASK',
                                    entityId: taskId,
                                    changes,
                                    userId: actor.userId,
                                    organizationId: actor.organizationId,
                                },
                                tx,
                            );
                        }
                    }

                    return updatedTask;
                },
            );

            logger.info('Updated task', { taskId, params });

            return task;
        }
        catch (error) {
            logger.error('Error updating task', {
                error,
                taskId,
                params,
            });
            throw error;
        }
    }

    /**
     * Delete a task
     */
    static async deleteTask(taskId: string, actor?: ActorContext) {
        try {
            await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                const taskToDelete = await tx.task.findUnique({
                    where: { id: taskId },
                    select: {
                        name: true,
                        description: true,
                        dueAt: true,
                        projectId: true,
                    },
                });

                if (actor && taskToDelete) {
                    const project = await tx.project.findUnique({
                        where: { id: taskToDelete.projectId },
                        select: { organizationId: true },
                    });

                    if (project) {
                        await ActionService.createAction(
                            {
                                type: 'DELETED',
                                entityType: 'TASK',
                                entityId: taskId,
                                changes: computeDeleteChanges(taskToDelete, [
                                    'name',
                                    'description',
                                    'dueAt',
                                ]),
                                userId: actor.userId,
                                organizationId: project.organizationId,
                            },
                            tx,
                        );
                    }
                }

                await tx.task.delete({
                    where: { id: taskId },
                });
            });

            logger.info('Deleted task', { taskId });
        }
        catch (error) {
            logger.error('Error deleting task', { error, taskId });
            throw error;
        }
    }

    /**
     * Attach a file to a task
     */
    static async attachFile(
        taskId: string,
        documentId: string,
        actor?: ActorContext,
    ) {
        try {
            const task = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const existing = await tx.task.findUnique({
                        where: { id: taskId },
                        select: { approvalStatus: true },
                    });
                    if (
                        existing?.approvalStatus === 'IN_REVIEW' ||
                        existing?.approvalStatus === 'COMPLETED'
                    ) {
                        throw new Error(
                            'Cannot edit a task that is in review or has been approved',
                        );
                    }

                    const updated = await tx.task.update({
                        where: { id: taskId },
                        data: {
                            linkedFiles: {
                                connect: { id: documentId },
                            },
                        },
                        include: TASK_INCLUDE,
                    });

                    if (actor) {
                        await ActionService.createAction(
                            {
                                type: 'UPDATED',
                                entityType: 'TASK',
                                entityId: taskId,
                                changes: {
                                    linkedFile: { from: null, to: documentId },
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

            logger.info('Attached file to task', { taskId, documentId });

            return task;
        }
        catch (error) {
            logger.error('Error attaching file to task', {
                error,
                taskId,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Remove a file from a task
     */
    static async removeFile(
        taskId: string,
        documentId: string,
        actor?: ActorContext,
    ) {
        try {
            const task = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const existing = await tx.task.findUnique({
                        where: { id: taskId },
                        select: { approvalStatus: true },
                    });
                    if (
                        existing?.approvalStatus === 'IN_REVIEW' ||
                        existing?.approvalStatus === 'COMPLETED'
                    ) {
                        throw new Error(
                            'Cannot edit a task that is in review or has been approved',
                        );
                    }

                    const updated = await tx.task.update({
                        where: { id: taskId },
                        data: {
                            linkedFiles: {
                                disconnect: { id: documentId },
                            },
                        },
                        include: TASK_INCLUDE,
                    });

                    if (actor) {
                        await ActionService.createAction(
                            {
                                type: 'UPDATED',
                                entityType: 'TASK',
                                entityId: taskId,
                                changes: {
                                    linkedFile: { from: documentId, to: null },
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

            logger.info('Removed file from task', { taskId, documentId });

            return task;
        }
        catch (error) {
            logger.error('Error removing file from task', {
                error,
                taskId,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Change task due date
     */
    static async changeDueDate(
        taskId: string,
        dueAt: Date | null,
        actor?: ActorContext,
    ) {
        try {
            const task = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const previousTask = await tx.task.findUnique({
                        where: { id: taskId },
                        select: { dueAt: true, approvalStatus: true },
                    });

                    if (
                        previousTask?.approvalStatus === 'IN_REVIEW' ||
                        previousTask?.approvalStatus === 'COMPLETED'
                    ) {
                        throw new Error(
                            'Cannot edit a task that is in review or has been approved',
                        );
                    }

                    const updated = await tx.task.update({
                        where: { id: taskId },
                        data: { dueAt },
                        include: TASK_INCLUDE,
                    });

                    if (actor && previousTask) {
                        const changes = computeChanges(
                            previousTask,
                            { dueAt },
                            ['dueAt'],
                        );
                        if (changes) {
                            await ActionService.createAction(
                                {
                                    type: 'UPDATED',
                                    entityType: 'TASK',
                                    entityId: taskId,
                                    changes,
                                    userId: actor.userId,
                                    organizationId: actor.organizationId,
                                },
                                tx,
                            );
                        }
                    }

                    return updated;
                },
            );

            logger.info('Changed task due date', { taskId, dueAt });

            return task;
        }
        catch (error) {
            logger.error('Error changing task due date', {
                error,
                taskId,
                dueAt,
            });
            throw error;
        }
    }

    /**
     * Copy a task including custom field values and linked files (but not comments)
     */
    static async copyTask(
        taskId: string,
        options?: {
            targetProjectId?: string;
            customFieldMapping?: Map<string, string>;
        },
        actor?: ActorContext,
    ) {
        try {
            const originalTask = await prisma.task.findUnique({
                where: { id: taskId },
                include: {
                    linkedFiles: {
                        select: { id: true },
                    },
                    customFieldValues: {
                        select: {
                            customFieldId: true,
                            value: true,
                        },
                    },
                },
            });

            if (!originalTask) {
                return null;
            }

            const targetProjectId =
                options?.targetProjectId ?? originalTask.projectId;
            const customFieldMapping = options?.customFieldMapping;

            const customFieldValuesCreate = originalTask.customFieldValues
                .map((cfv: { customFieldId: string; value: string }) => {
                    const newCustomFieldId = customFieldMapping
                        ? customFieldMapping.get(cfv.customFieldId)
                        : cfv.customFieldId;

                    if (!newCustomFieldId) {
                        return null;
                    }

                    return {
                        value: cfv.value,
                        customField: {
                            connect: { id: newCustomFieldId },
                        },
                    };
                })
                .filter(
                    (
                        item: {
                            value: string;
                            customField: { connect: { id: string } };
                        } | null,
                    ): item is NonNullable<typeof item> => item !== null,
                );

            // Copied tasks start fresh in IN_PREPARATION
            // Atomically claim the next task number for the target project
            const copiedTask = await prisma.$transaction(
                async (tx: Prisma.TransactionClient) => {
                    const updatedProject = await tx.project.update({
                        where: { id: targetProjectId },
                        data: { nextTaskNumber: { increment: 1 } },
                        select: { nextTaskNumber: true },
                    });
                    const taskNumber = updatedProject.nextTaskNumber - 1;

                    return tx.task.create({
                        data: {
                            name: `Copy of ${originalTask.name}`,
                            description: originalTask.description,
                            dueAt: originalTask.dueAt,
                            createdById: originalTask.createdById,
                            projectId: targetProjectId,
                            taskNumber,
                            linkedFiles: {
                                connect: originalTask.linkedFiles.map(
                                    (file: { id: string }) => ({
                                        id: file.id,
                                    }),
                                ),
                            },
                            customFieldValues: {
                                create: customFieldValuesCreate,
                            },
                        },
                        include: TASK_INCLUDE,
                    });
                },
            );

            if (actor) {
                const project = await prisma.project.findUnique({
                    where: { id: targetProjectId },
                    select: { organizationId: true },
                });
                if (project) {
                    await ActionService.createAction({
                        type: 'CREATED',
                        entityType: 'TASK',
                        entityId: copiedTask.id,
                        changes: {
                            copiedFrom: { from: null, to: taskId },
                            name: { from: null, to: copiedTask.name },
                        },
                        userId: actor.userId,
                        organizationId: project.organizationId,
                    });
                }
            }

            logger.info('Copied task', {
                originalTaskId: taskId,
                copiedTaskId: copiedTask.id,
                projectId: targetProjectId,
            });

            return copiedTask;
        }
        catch (error) {
            logger.error('Error copying task', { error, taskId });
            throw error;
        }
    }
}
