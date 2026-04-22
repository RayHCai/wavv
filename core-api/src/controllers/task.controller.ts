import { Response } from 'express';
import { CustomField } from '@prisma/client';
import { ServiceAuthRequest } from '../types';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { CustomFieldService } from '../services/customField.service';
import { ApprovalService } from '../services/approval.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { prisma } from '../lib/prisma';
import {
    requireUser,
    handleControllerError,
    notifyMembers,
} from '../utils/controller-helpers';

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
            const user = await requireUser(req, res);
            if (!user) return;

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

            notifyMembers(
                (project as any).memberships ?? [],
                'task-created',
                {
                    clerkId: req.clerkUserId!,
                    name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                },
                { taskName: task.name, projectName: project.name },
            );

            return ResponseUtil.success(res, task, 201);
        }
        catch (error) {
            return handleControllerError(res, error, 'create task', {
                clerkUserId: req.clerkUserId!,
                projectId,
                name,
            });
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
            return handleControllerError(res, error, 'fetch task', {
                userId,
                projectId,
                taskId: id,
            });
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
            return handleControllerError(res, error, 'fetch tasks', {
                userId,
                projectId,
            });
        }
    }

    /**
     * Update a task's basic information
     * PATCH /api/v1/projects/:projectId/tasks/:id
     */
    static async updateTask(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;
        const { name, description, dueAt, sectionId, customFields } = req.body;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
                    notifyMembers(
                        (proj as any).memberships ?? [],
                        'task-updated',
                        {
                            clerkId: req.clerkUserId!,
                            name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                        },
                        { taskName: task.name, projectName: proj.name },
                    );
                }
            }

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            return handleControllerError(res, error, 'update task', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId: id,
            });
        }
    }

    /**
     * Delete a task
     * DELETE /api/v1/projects/:projectId/tasks/:id
     */
    static async deleteTask(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
                notifyMembers(
                    (proj as any).memberships ?? [],
                    'task-deleted',
                    {
                        clerkId: req.clerkUserId!,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    { taskName, projectName: proj.name },
                );
            }

            return ResponseUtil.success(res, {
                message: 'Task deleted successfully',
            });
        }
        catch (error) {
            return handleControllerError(res, error, 'delete task', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId: id,
            });
        }
    }

    /**
     * Bulk reorder tasks
     * PATCH /api/v1/projects/:projectId/tasks/reorder
     */
    static async reorderTasks(req: ServiceAuthRequest, res: Response) {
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
            return handleControllerError(res, error, 'reorder tasks', {
                projectId,
            });
        }
    }

    /**
     * Attach a file to a task
     * POST /api/v1/projects/:projectId/tasks/:id/files
     */
    static async attachFile(req: ServiceAuthRequest, res: Response) {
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
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(res, error, 'attach file to task', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId: id,
                documentId,
            });
        }
    }

    /**
     * Remove a file from a task
     * DELETE /api/v1/projects/:projectId/tasks/:id/files/:documentId
     */
    static async removeFile(req: ServiceAuthRequest, res: Response) {
        const { projectId, id, documentId } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(res, error, 'remove file from task', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId: id,
                documentId,
            });
        }
    }

    /**
     * Change task due date
     * PATCH /api/v1/projects/:projectId/tasks/:id/due-date
     */
    static async changeDueDate(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;
        const { dueAt } = req.body;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(res, error, 'change task due date', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId: id,
                dueAt,
            });
        }
    }

    /**
     * Copy a task
     * POST /api/v1/projects/:projectId/tasks/:id/copy
     */
    static async copyTask(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(res, error, 'copy task', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId: id,
            });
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
