import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { TaskCommentService } from '../services/task-comment.service';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { triggerNotification } from '../lib/knock';
import { prisma } from '../lib/prisma';

export class TaskCommentController {
    /**
     * Create a new comment (including replies)
     * POST /api/v1/projects/:projectId/tasks/:taskId/comments
     */
    static async createComment(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { comment, parentCommentId, linkedFileIds } = req.body;
        const { projectId, taskId } = req.params;

        if (!comment) {
            return ResponseUtil.error(
                res,
                'Comment text is required',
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

            const task = await TaskService.getTaskById(taskId);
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
                    'Only project members and owners can comment on tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            // If this is a reply, verify the parent comment exists and belongs to the same task
            if (parentCommentId) {
                const parentComment =
                    await TaskCommentService.getCommentById(parentCommentId);
                if (!parentComment) {
                    return ResponseUtil.error(
                        res,
                        'Parent comment not found',
                        404,
                        'NOT_FOUND',
                    );
                }
                if (parentComment.parentTaskId !== taskId) {
                    return ResponseUtil.error(
                        res,
                        'Parent comment does not belong to this task',
                        400,
                        'VALIDATION_ERROR',
                    );
                }
            }

            const newComment = await TaskCommentService.createComment(
                {
                    comment,
                    parentTaskId: taskId,
                    parentCommentId,
                    createdById: user.id,
                    linkedFileIds,
                },
                { userId: user.id, organizationId: user.organizationId! },
            );

            const proj = await ProjectService.getProjectById(projectId);
            const taskWithWatchers = await prisma.taskWatcher.findMany({
                where: { taskId: task.id },
                include: { user: { select: { clerkId: true } } },
            });
            const watcherClerkIds = (
                taskWithWatchers as Array<{ user: { clerkId: string | null } }>
            )
                .map((w) => w.user.clerkId)
                .filter(Boolean) as string[];

            if (proj) {
                const allUsers = ((proj as any).memberships ?? []).map(
                    (m: any) => m.user,
                );
                const memberClerkIds = allUsers.map(
                    (u: any) => u.clerkId,
                ) as string[];
                const recipients = [
                    ...new Set([...memberClerkIds, ...watcherClerkIds]),
                ].filter((id) => id !== req.clerkUserId);
                if (recipients.length > 0) {
                    triggerNotification(
                        'comment-added',
                        {
                            id: req.clerkUserId,
                            name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                        },
                        recipients,
                        {
                            taskName: task.name,
                            projectName: proj.name,
                            comment,
                        },
                    );
                }
            }

            return ResponseUtil.success(res, newComment, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create comment', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
            });
            return ResponseUtil.error(
                res,
                `Failed to create comment: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all comments for a task (returns parent comments with their replies)
     * GET /api/v1/projects/:projectId/tasks/:taskId/comments
     */
    static async getCommentsByTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId } = req.params;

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

            const task = await TaskService.getTaskById(taskId);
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
                    'You do not have permission to view comments for this task',
                    403,
                    'FORBIDDEN',
                );
            }

            const comments = await TaskCommentService.getCommentsByTask(taskId);

            return ResponseUtil.success(res, comments);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch comments', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch comments: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a specific comment by ID
     * GET /api/v1/projects/:projectId/tasks/:taskId/comments/:id
     */
    static async getComment(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId, id } = req.params;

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

            const comment = await TaskCommentService.getCommentById(id);
            if (!comment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (comment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const task = await TaskService.getTaskById(taskId);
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
                    'You do not have permission to view this comment',
                    403,
                    'FORBIDDEN',
                );
            }

            return ResponseUtil.success(res, comment);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch comment', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
                commentId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch comment: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a comment
     * PATCH /api/v1/projects/:projectId/tasks/:taskId/comments/:id
     */
    static async updateComment(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId, id } = req.params;
        const { comment } = req.body;

        if (!comment) {
            return ResponseUtil.error(
                res,
                'Comment text is required',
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

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!existingComment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const task = await TaskService.getTaskById(taskId);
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

            // Only the comment author or project owners can edit comments
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            const isAuthor = existingComment.createdById === user.id;

            if (!isAuthor && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the comment author or project owners can edit comments',
                    403,
                    'FORBIDDEN',
                );
            }

            const updatedComment = await TaskCommentService.updateComment(
                id,
                { comment },
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update comment', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
                commentId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update comment: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a comment (and all replies if it's a parent comment)
     * DELETE /api/v1/projects/:projectId/tasks/:taskId/comments/:id
     */
    static async deleteComment(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId, id } = req.params;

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

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!existingComment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const task = await TaskService.getTaskById(taskId);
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

            // Only the comment author or project owners can delete comments
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            const isAuthor = existingComment.createdById === user.id;

            if (!isAuthor && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the comment author or project owners can delete comments',
                    403,
                    'FORBIDDEN',
                );
            }

            await TaskCommentService.deleteComment(id, {
                userId: user.id,
                organizationId: user.organizationId!,
            });

            return ResponseUtil.success(res, {
                message: 'Comment deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete comment', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
                commentId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete comment: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Set resolved status for a comment
     * PATCH /api/v1/projects/:projectId/tasks/:taskId/comments/:id/resolved
     */
    static async setResolvedStatus(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId, id } = req.params;
        const { resolved } = req.body;

        if (typeof resolved !== 'boolean') {
            return ResponseUtil.error(
                res,
                'Resolved status must be a boolean',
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

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!existingComment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const task = await TaskService.getTaskById(taskId);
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
                    'Only project members and owners can resolve comments',
                    403,
                    'FORBIDDEN',
                );
            }

            const updatedComment = await TaskCommentService.setResolvedStatus(
                id,
                resolved,
                user.id,
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to set comment resolved status', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
                commentId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to set comment resolved status: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Link files to a comment
     * POST /api/v1/projects/:projectId/tasks/:taskId/comments/:id/files
     */
    static async linkFiles(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId, id } = req.params;
        const { documentIds } = req.body;

        if (!documentIds || !Array.isArray(documentIds)) {
            return ResponseUtil.error(
                res,
                'Document IDs must be an array',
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

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!existingComment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const task = await TaskService.getTaskById(taskId);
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
                    'Only project members and owners can link files to comments',
                    403,
                    'FORBIDDEN',
                );
            }

            const updatedComment = await TaskCommentService.linkFiles(
                id,
                documentIds,
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to link files to comment', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
                commentId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to link files to comment: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Unlink a file from a comment
     * DELETE /api/v1/projects/:projectId/tasks/:taskId/comments/:id/files/:documentId
     */
    static async unlinkFile(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId, id, documentId } = req.params;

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

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!existingComment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const task = await TaskService.getTaskById(taskId);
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

            // Only comment author or project owners can unlink files
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            const isAuthor = existingComment.createdById === user.id;

            if (!isAuthor && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only comment author or project owners can unlink files',
                    403,
                    'FORBIDDEN',
                );
            }

            const updatedComment = await TaskCommentService.unlinkFile(
                id,
                documentId,
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to unlink file from comment', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId,
                taskId,
                commentId: id,
                documentId,
            });
            return ResponseUtil.error(
                res,
                `Failed to unlink file from comment: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Toggle a reaction on a comment
     * POST /api/v1/projects/:projectId/tasks/:taskId/comments/:id/reactions
     */
    static async toggleReaction(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;
        const { emoji } = req.body;

        if (!emoji) {
            return ResponseUtil.error(
                res,
                'Emoji is required',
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

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!existingComment) {
                return ResponseUtil.error(
                    res,
                    'Comment not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify project access
            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(res, 'Forbidden', 403, 'FORBIDDEN');
            }

            const result = await TaskCommentService.toggleReaction(
                id,
                user.id,
                emoji,
            );

            return ResponseUtil.success(res, result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to toggle reaction', { error: errorMessage });
            return ResponseUtil.error(
                res,
                'Failed to toggle reaction',
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
