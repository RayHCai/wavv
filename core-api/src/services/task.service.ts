import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { TaskStatus } from '@prisma/client';

export interface CreateTaskParams {
    name: string;
    description?: string;
    projectId: string;
    categoryId?: string;
    dueAt?: Date;
    status?: TaskStatus;
}

export interface UpdateTaskParams {
    name?: string;
    description?: string;
    categoryId?: string | null;
    dueAt?: Date | null;
}

export class TaskService {
    /**
     * Create a new task
     */
    static async createTask(params: CreateTaskParams) {
        try {
            const task = await prisma.task.create({
                data: {
                    name: params.name,
                    description: params.description,
                    dueAt: params.dueAt,
                    status: params.status || TaskStatus.PENDING,
                    project: {
                        connect: { id: params.projectId },
                    },
                    ...(params.categoryId && {
                        category: {
                            connect: { id: params.categoryId },
                        },
                    }),
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Created new task', {
                taskId: task.id,
                projectId: params.projectId,
                name: params.name,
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
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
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
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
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

            if (params.categoryId !== undefined) {
                if (params.categoryId) {
                    data.category = { connect: { id: params.categoryId } };
                }
                else {
                    data.category = { disconnect: true };
                }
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
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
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
     * Move task to a different category
     */
    static async moveTaskToCategory(taskId: string, categoryId: string | null) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    category: categoryId
                        ? { connect: { id: categoryId } }
                        : { disconnect: true },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Moved task to category', { taskId, categoryId });

            return task;
        }
        catch (error) {
            logger.error('Error moving task to category', {
                error,
                taskId,
                categoryId,
            });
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
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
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
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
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
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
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
     * Change task status
     */
    static async changeStatus(taskId: string, status: TaskStatus) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    status: status,
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Changed task status', { taskId, status });

            return task;
        }
        catch (error) {
            logger.error('Error changing task status', {
                error,
                taskId,
                status,
            });
            throw error;
        }
    }

    /**
     * Add a preparer to a task
     */
    static async addPreparer(taskId: string, userId: string) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    preparers: {
                        connect: { id: userId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Added preparer to task', { taskId, userId });

            return task;
        }
        catch (error) {
            logger.error('Error adding preparer to task', {
                error,
                taskId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Remove a preparer from a task
     */
    static async removePreparer(taskId: string, userId: string) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    preparers: {
                        disconnect: { id: userId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Removed preparer from task', { taskId, userId });

            return task;
        }
        catch (error) {
            logger.error('Error removing preparer from task', {
                error,
                taskId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Add a reviewer to a task
     */
    static async addReviewer(taskId: string, userId: string) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    reviewers: {
                        connect: { id: userId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Added reviewer to task', { taskId, userId });

            return task;
        }
        catch (error) {
            logger.error('Error adding reviewer to task', {
                error,
                taskId,
                userId,
            });
            throw error;
        }
    }

    /**
     * Remove a reviewer from a task
     */
    static async removeReviewer(taskId: string, userId: string) {
        try {
            const task = await prisma.task.update({
                where: { id: taskId },
                data: {
                    reviewers: {
                        disconnect: { id: userId },
                    },
                },
                include: {
                    project: {
                        select: {
                            id: true,
                            description: true,
                        },
                    },
                    category: {
                        select: {
                            id: true,
                            name: true,
                            description: true,
                            color: true,
                        },
                    },
                    preparers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reviewers: {
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    linkedFiles: {
                        select: {
                            id: true,
                            filename: true,
                            originalName: true,
                            filesize: true,
                            mimeType: true,
                            status: true,
                        },
                    },
                },
            });

            logger.info('Removed reviewer from task', { taskId, userId });

            return task;
        }
        catch (error) {
            logger.error('Error removing reviewer from task', {
                error,
                taskId,
                userId,
            });
            throw error;
        }
    }
}
