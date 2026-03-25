import { Response } from 'express';
import { CustomField } from '@prisma/client';
import { ServiceAuthRequest } from '../types';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';
import { CustomFieldService } from '../services/customField.service';
import { ApprovalService } from '../services/approval.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { triggerNotification } from '../lib/knock';
import { prisma } from '../lib/prisma';

/**
 * Parse a date-only string (YYYY-MM-DD) or ISO datetime string into a Date at noon UTC.
 * Using noon UTC prevents timezone-related off-by-one errors when clients display the date.
 */
function parseDateToNoonUTC(dateStr: string): Date {
    const datePart = dateStr.split('T')[0];
    return new Date(`${datePart}T12:00:00.000Z`);
}

export class TaskController {
    /**
     * Create a new task
     * POST /api/v1/projects/:projectId/tasks
     */
    static async createTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { name, description, dueAt, customFields, sectionId } = req.body;
        const { projectId } = req.params;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Task name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project members and owners can create tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            // Validate custom fields if provided
            if (customFields) {
                // Get all custom fields for this project
                const projectCustomFields =
                    await CustomFieldService.getCustomFieldsByProject(
                        projectId,
                    );

                // Create a map for easy lookup
                const customFieldMap = new Map(
                    projectCustomFields.map((cf: CustomField) => [cf.id, cf]),
                );

                // Check if all provided customFieldIds exist in the project
                const providedFieldIds = Object.keys(customFields);
                for (const fieldId of providedFieldIds) {
                    if (!customFieldMap.has(fieldId)) {
                        return ResponseUtil.error(
                            res,
                            `Custom field with ID '${fieldId}' does not exist in this project`,
                            400,
                            'VALIDATION_ERROR',
                        );
                    }
                }

                // Validate each custom field value against its data type
                for (const fieldId of providedFieldIds) {
                    const customField = customFieldMap.get(fieldId)!;
                    const value = customFields[fieldId];

                    const validation =
                        await CustomFieldService.validateCustomFieldValue(
                            customField,
                            value,
                        );

                    if (!validation.valid) {
                        return ResponseUtil.error(
                            res,
                            validation.error,
                            400,
                            'VALIDATION_ERROR',
                        );
                    }
                }
            }

            const task = await TaskService.createTask({
                name,
                description,
                projectId,
                dueAt: dueAt ? parseDateToNoonUTC(dueAt) : undefined,
                customFields,
                sectionId,
                createdById: user.id,
            });

            const allUsers = ((project as any).memberships ?? []).map(
                (m: any) => m.user,
            );
            const recipients = [
                ...new Set(allUsers.map((u: any) => u.clerkId)),
            ].filter((id) => id !== req.clerkUserId) as string[];
            if (recipients.length > 0) {
                triggerNotification(
                    'task-created',
                    {
                        id: req.clerkUserId,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    recipients,
                    { taskName: task.name, projectName: project.name },
                );
            }

            return ResponseUtil.success(res, task, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                name,
            });
            return ResponseUtil.error(
                res,
                `Failed to create task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a task by ID
     * GET /api/v1/projects/:projectId/tasks/:id
     */
    static async getTask(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { userId } = req.authContext;

        try {
            const task = await TaskService.getTaskById(id);
            if (!task) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                userId,
            );
            const isOwner = await ProjectService.isUserOwner(projectId, userId);

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this task',
                    403,
                    'FORBIDDEN',
                );
            }

            const approvalChain =
                await ApprovalService.computeApprovalChain(id);

            return ResponseUtil.success(res, { ...task, approvalChain });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch task', {
                error: errorMessage,
                userId,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all tasks for a project
     * GET /api/v1/projects/:projectId/tasks
     */
    static async getTasksByProject(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;
        const { userId } = req.authContext;

        try {
            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                userId,
            );
            const isOwner = await ProjectService.isUserOwner(projectId, userId);

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view tasks for this project',
                    403,
                    'FORBIDDEN',
                );
            }

            const tasks = await TaskService.getTasksByProject(projectId);

            const tasksWithChains = await Promise.all(
                tasks.map(async (task) => {
                    const approvalChain =
                        await ApprovalService.computeApprovalChain(task.id);
                    return { ...task, approvalChain };
                }),
            );

            return ResponseUtil.success(res, tasksWithChains);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch tasks by project', {
                error: errorMessage,
                userId,
                projectId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch tasks: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a task's basic information
     * PATCH /api/v1/projects/:projectId/tasks/:id
     */
    static async updateTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { name, description, dueAt, sectionId, customFields } = req.body;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingTask = await TaskService.getTaskById(id);
            if (!existingTask) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingTask.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project members and owners can update tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.updateTask(
                id,
                {
                    name,
                    description,
                    dueAt: dueAt
                        ? parseDateToNoonUTC(dueAt)
                        : dueAt === null
                            ? null
                            : undefined,
                    sectionId: sectionId !== undefined ? sectionId : undefined,
                    customFields,
                },
                {
                    userId: user.id,
                    organizationId: user.organizationId,
                },
            );

            if (name || description) {
                const proj = await ProjectService.getProjectById(projectId);
                if (proj) {
                    const allUsers = ((proj as any).memberships ?? []).map(
                        (m: any) => m.user,
                    );
                    const recipients = [
                        ...new Set(allUsers.map((u: any) => u.clerkId)),
                    ].filter((id) => id !== req.clerkUserId) as string[];
                    if (recipients.length > 0) {
                        triggerNotification(
                            'task-updated',
                            {
                                id: req.clerkUserId,
                                name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                            },
                            recipients,
                            { taskName: task.name, projectName: proj.name },
                        );
                    }
                }
            }

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a task
     * DELETE /api/v1/projects/:projectId/tasks/:id
     */
    static async deleteTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingTask = await TaskService.getTaskById(id);
            if (!existingTask) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingTask.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can delete tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            // Capture data before deletion for notification
            const taskName = existingTask.name;
            const proj = await ProjectService.getProjectById(projectId);

            await TaskService.deleteTask(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            if (proj) {
                const allUsers = ((proj as any).memberships ?? []).map(
                    (m: any) => m.user,
                );
                const recipients = [
                    ...new Set(allUsers.map((u: any) => u.clerkId)),
                ].filter((id) => id !== req.clerkUserId) as string[];
                if (recipients.length > 0) {
                    triggerNotification(
                        'task-deleted',
                        {
                            id: req.clerkUserId,
                            name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                        },
                        recipients,
                        { taskName, projectName: proj.name },
                    );
                }
            }

            return ResponseUtil.success(res, {
                message: 'Task deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Bulk reorder tasks
     * PATCH /api/v1/projects/:projectId/tasks/reorder
     */
    static async reorderTasks(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;
        const { orders } = req.body;

        if (
            !Array.isArray(orders) ||
            orders.some(
                (o: any) =>
                    typeof o.id !== 'string' || typeof o.order !== 'number',
            )
        ) {
            return ResponseUtil.error(
                res,
                'orders must be an array of { id, order }',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            await TaskService.reorderTasks(orders);
            return ResponseUtil.success(res, {
                message: 'Tasks reordered successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to reorder tasks', {
                error: errorMessage,
                projectId,
            });
            return ResponseUtil.error(
                res,
                `Failed to reorder tasks: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Attach a file to a task
     * POST /api/v1/projects/:projectId/tasks/:id/files
     */
    static async attachFile(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { documentId } = req.body;

        if (!documentId) {
            return ResponseUtil.error(
                res,
                'Document ID is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingTask = await TaskService.getTaskById(id);
            if (!existingTask) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingTask.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project members and owners can attach files to tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.attachFile(id, documentId, {
                userId: user.id,
                organizationId: user.organizationId!,
            });

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to attach file to task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                documentId,
            });
            return ResponseUtil.error(
                res,
                `Failed to attach file to task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Remove a file from a task
     * DELETE /api/v1/projects/:projectId/tasks/:id/files/:documentId
     */
    static async removeFile(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id, documentId } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingTask = await TaskService.getTaskById(id);
            if (!existingTask) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingTask.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project members and owners can remove files from tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.removeFile(id, documentId, {
                userId: user.id,
                organizationId: user.organizationId!,
            });

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove file from task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                documentId,
            });
            return ResponseUtil.error(
                res,
                `Failed to remove file from task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Change task due date
     * PATCH /api/v1/projects/:projectId/tasks/:id/due-date
     */
    static async changeDueDate(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { dueAt } = req.body;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingTask = await TaskService.getTaskById(id);
            if (!existingTask) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingTask.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project members and owners can change task due dates',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.changeDueDate(
                id,
                dueAt ? parseDateToNoonUTC(dueAt) : null,
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to change task due date', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                dueAt,
            });
            return ResponseUtil.error(
                res,
                `Failed to change task due date: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Copy a task
     * POST /api/v1/projects/:projectId/tasks/:id/copy
     */
    static async copyTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const existingTask = await TaskService.getTaskById(id);
            if (!existingTask) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingTask.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project members and owners can copy tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const copiedTask = await TaskService.copyTask(id, undefined, {
                userId: user.id,
                organizationId: user.organizationId!,
            });

            return ResponseUtil.success(res, copiedTask, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to copy task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to copy task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Toggle watch status for a task
     * POST /api/v1/projects/:projectId/tasks/:id/watch
     */
    static async toggleWatch(req: ServiceAuthRequest, res: Response) {
        const { id: taskId } = req.params;

        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { userId } = req.authContext;

        try {
            const existing = await prisma.taskWatcher.findUnique({
                where: { taskId_userId: { taskId, userId } },
            });

            if (existing) {
                await prisma.taskWatcher.delete({
                    where: { taskId_userId: { taskId, userId } },
                });
                return ResponseUtil.success(res, { watching: false });
            }
            else {
                await prisma.taskWatcher.create({
                    data: { taskId, userId },
                });
                return ResponseUtil.success(res, { watching: true });
            }
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to toggle task watch', {
                error: errorMessage,
                taskId,
                userId,
            });
            return ResponseUtil.error(
                res,
                'Failed to toggle watch',
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get watch status for a task
     * GET /api/v1/projects/:projectId/tasks/:id/watch
     */
    static async getWatchStatus(req: ServiceAuthRequest, res: Response) {
        const { id: taskId } = req.params;

        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { userId } = req.authContext;

        try {
            const watcher = await prisma.taskWatcher.findUnique({
                where: { taskId_userId: { taskId, userId } },
            });
            return ResponseUtil.success(res, { watching: !!watcher });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get watch status', {
                error: errorMessage,
                taskId,
                userId,
            });
            return ResponseUtil.error(
                res,
                'Failed to get watch status',
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
