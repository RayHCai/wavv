import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { CategoryService } from '../services/category.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { TaskStatus } from '@prisma/client';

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

        const { name, description, categoryId, dueAt, status } = req.body;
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

            // If categoryId is provided, verify it belongs to the project
            if (categoryId) {
                const category =
                    await CategoryService.getCategoryById(categoryId);
                if (!category) {
                    return ResponseUtil.error(
                        res,
                        'Category not found',
                        404,
                        'NOT_FOUND',
                    );
                }
                if (category.projectId !== projectId) {
                    return ResponseUtil.error(
                        res,
                        'Category does not belong to this project',
                        400,
                        'VALIDATION_ERROR',
                    );
                }
            }

            const task = await TaskService.createTask({
                name,
                description,
                projectId,
                categoryId,
                dueAt: dueAt ? new Date(dueAt) : undefined,
                status,
            });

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
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this task',
                    403,
                    'FORBIDDEN',
                );
            }

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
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
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;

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
                    'You do not have permission to view tasks for this project',
                    403,
                    'FORBIDDEN',
                );
            }

            const tasks = await TaskService.getTasksByProject(projectId);

            return ResponseUtil.success(res, tasks);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch tasks by project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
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
        const { name, description, categoryId, dueAt } = req.body;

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

            // If categoryId is provided, verify it belongs to the project
            if (categoryId) {
                const category =
                    await CategoryService.getCategoryById(categoryId);
                if (!category) {
                    return ResponseUtil.error(
                        res,
                        'Category not found',
                        404,
                        'NOT_FOUND',
                    );
                }
                if (category.projectId !== projectId) {
                    return ResponseUtil.error(
                        res,
                        'Category does not belong to this project',
                        400,
                        'VALIDATION_ERROR',
                    );
                }
            }

            const task = await TaskService.updateTask(id, {
                name,
                description,
                categoryId,
                dueAt: dueAt
                    ? new Date(dueAt)
                    : dueAt === null
                        ? null
                        : undefined,
            });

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

            await TaskService.deleteTask(id);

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
     * Move task to a different category
     * PATCH /api/v1/projects/:projectId/tasks/:id/category
     */
    static async moveTaskToCategory(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { categoryId } = req.body;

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

            // If categoryId is provided (not null), verify it belongs to the project
            if (categoryId) {
                const category =
                    await CategoryService.getCategoryById(categoryId);
                if (!category) {
                    return ResponseUtil.error(
                        res,
                        'Category not found',
                        404,
                        'NOT_FOUND',
                    );
                }
                if (category.projectId !== projectId) {
                    return ResponseUtil.error(
                        res,
                        'Category does not belong to this project',
                        400,
                        'VALIDATION_ERROR',
                    );
                }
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
                    'Only project members and owners can move tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.moveTaskToCategory(id, categoryId);

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to move task to category', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                categoryId,
            });
            return ResponseUtil.error(
                res,
                `Failed to move task to category: ${errorMessage}`,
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

            const task = await TaskService.attachFile(id, documentId);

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

            const task = await TaskService.removeFile(id, documentId);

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
                dueAt ? new Date(dueAt) : null,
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
     * Change task status
     * PATCH /api/v1/projects/:projectId/tasks/:id/status
     */
    static async changeStatus(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { status } = req.body;

        if (!status) {
            return ResponseUtil.error(
                res,
                'Status is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (!Object.values(TaskStatus).includes(status)) {
            return ResponseUtil.error(
                res,
                'Invalid status value',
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
                    'Only project members and owners can change task status',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.changeStatus(id, status);

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to change task status', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                status,
            });
            return ResponseUtil.error(
                res,
                `Failed to change task status: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Add a preparer to a task
     * POST /api/v1/projects/:projectId/tasks/:id/preparers
     */
    static async addPreparer(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { userId } = req.body;

        if (!userId) {
            return ResponseUtil.error(
                res,
                'User ID is required',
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

            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can add preparers to tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const userToAdd = await UserService.getUserById(userId);
            if (!userToAdd) {
                return ResponseUtil.error(
                    res,
                    'User to add not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const task = await TaskService.addPreparer(id, userId);

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add preparer to task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                userId,
            });
            return ResponseUtil.error(
                res,
                `Failed to add preparer: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Remove a preparer from a task
     * DELETE /api/v1/projects/:projectId/tasks/:id/preparers/:userId
     */
    static async removePreparer(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id, userId } = req.params;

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
                    'Only project owners can remove preparers from tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.removePreparer(id, userId);

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove preparer from task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                userId,
            });
            return ResponseUtil.error(
                res,
                `Failed to remove preparer: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Add a reviewer to a task
     * POST /api/v1/projects/:projectId/tasks/:id/reviewers
     */
    static async addReviewer(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { userId } = req.body;

        if (!userId) {
            return ResponseUtil.error(
                res,
                'User ID is required',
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

            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can add reviewers to tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const userToAdd = await UserService.getUserById(userId);
            if (!userToAdd) {
                return ResponseUtil.error(
                    res,
                    'User to add not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const task = await TaskService.addReviewer(id, userId);

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add reviewer to task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                userId,
            });
            return ResponseUtil.error(
                res,
                `Failed to add reviewer: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Remove a reviewer from a task
     * DELETE /api/v1/projects/:projectId/tasks/:id/reviewers/:userId
     */
    static async removeReviewer(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id, userId } = req.params;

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
                    'Only project owners can remove reviewers from tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const task = await TaskService.removeReviewer(id, userId);

            return ResponseUtil.success(res, task);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove reviewer from task', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId: id,
                userId,
            });
            return ResponseUtil.error(
                res,
                `Failed to remove reviewer: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
