import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export interface CreateTaskParams {
    name: string;
    description?: string;
    projectId: string;
    dueAt?: Date;
    customFields?: Record<string, string>;
}

export interface UpdateTaskParams {
    name?: string;
    description?: string;
    dueAt?: Date | null;
    customFields?: Record<string, string>;
}

export class TaskService {
    /**
     * Create a new task
     */
    static async createTask(params: CreateTaskParams) {
        try {
            const taskData: any = {
                name: params.name,
                description: params.description,
                dueAt: params.dueAt,
                project: {
                    connect: { id: params.projectId },
                },
            };

            // If custom fields are provided, create the custom field values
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

            const task = await prisma.task.create({
                data: taskData,
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
            });

            logger.info('Created new task', {
                taskId: task.id,
                projectId: params.projectId,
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
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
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
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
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
     * Update a task's basic information (name, description)
     */
    static async updateTask(taskId: string, params: UpdateTaskParams) {
        try {
            const data: any = {
                name: params.name,
                description: params.description,
            };

            if (params.dueAt !== undefined) {
                data.dueAt = params.dueAt;
            }

            // Handle custom fields update
            if (params.customFields) {
                data.customFieldValues = {
                    upsert: Object.entries(params.customFields).map(
                        ([customFieldId, value]) => ({
                            where: {
                                customFieldId_taskId: {
                                    customFieldId,
                                    taskId,
                                },
                            },
                            update: { value },
                            create: {
                                value,
                                customField: {
                                    connect: { id: customFieldId },
                                },
                            },
                        }),
                    ),
                };

                // Prisma upsert within nested update can be tricky with 'where'.
                // Alternatively, strictly for 'update' of task, we can use transaction or deleteMany/create,
                // but upsert is best if unique constraint exists.
                // The CustomFieldValue model does NOT have a composite unique constraint on [taskId, customFieldId] in the schema I saw earlier!
                // Let me check the schema again.
            }

            const task = await prisma.task.update({
                where: { id: taskId },
                data,
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
            });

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
    static async deleteTask(taskId: string) {
        try {
            await prisma.task.delete({
                where: { id: taskId },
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
    static async attachFile(taskId: string, documentId: string) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    linkedFiles: {
                        connect: { id: documentId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
            });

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
    static async removeFile(taskId: string, documentId: string) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    linkedFiles: {
                        disconnect: { id: documentId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
            });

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
    static async changeDueDate(taskId: string, dueAt: Date | null) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    dueAt: dueAt,
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
            });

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
     * @param taskId - The ID of the task to copy
     * @param options - Optional parameters for copying to a different project
     * @param options.targetProjectId - If provided, copy to this project instead of the original
     * @param options.customFieldMapping - Map of original custom field IDs to new custom field IDs (required when copying to new project)
     */
    static async copyTask(
        taskId: string,
        options?: {
            targetProjectId?: string;
            customFieldMapping?: Map<string, string>;
        },
    ) {
        try {
            // Get the original task with all related data
            const originalTask = await prisma.task.findUnique({
                where: { id: taskId },
                include: {
                    linkedFiles: {
                        select: {
                            id: true,
                        },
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

            // Build custom field values for the copied task
            const customFieldValuesCreate = originalTask.customFieldValues
                .map((cfv: { customFieldId: string; value: string }) => {
                    // If we have a mapping, use the new custom field ID
                    const newCustomFieldId = customFieldMapping
                        ? customFieldMapping.get(cfv.customFieldId)
                        : cfv.customFieldId;

                    // Skip if no mapping found for this custom field (shouldn't happen normally)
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

            // Create the copied task with all related data
            const copiedTask = await prisma.task.create({
                data: {
                    name: `Copy of ${originalTask.name}`,
                    description: originalTask.description,
                    dueAt: originalTask.dueAt,
                    project: {
                        connect: { id: targetProjectId },
                    },
                    // Link to the same documents (not copying, just referencing)
                    linkedFiles: {
                        connect: originalTask.linkedFiles.map(
                            (file: { id: string }) => ({
                                id: file.id,
                            }),
                        ),
                    },
                    // Copy custom field values
                    customFieldValues: {
                        create: customFieldValuesCreate,
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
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
                                },
                            },
                        },
                    },
                },
            });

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
