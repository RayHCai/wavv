import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '../types';
import { TaskCommentService } from '../services/task-comment.service';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { ResponseUtil } from '../utils/response';
import { triggerNotification } from '../lib/knock';
import { prisma } from '../lib/prisma';
import {
    requireUser,
    handleControllerError,
    requireResource,
    requireProjectMemberOrOwner,
    getFullName,
} from '../utils/controller-helpers';
import { PmEmbeddingService } from '../services/pm-embedding.service';

export class TaskCommentController {
    /**
     * Create a new comment (including replies)
     * POST /api/v1/projects/:projectId/tasks/:taskId/comments
     */
    static async createComment(req: ServiceAuthRequest, res: Response) {
        const { comment, parentCommentId, linkedFileIds } = req.body;
        const { projectId, taskId } = req.params;

        if (!comment) {
            return ResponseUtil.error(
                res,
                'Comment text is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            if (
                !(await requireProjectMemberOrOwner(
                    res,
                    projectId,
                    user.id,
                    'Only project members and owners can comment on tasks',
                ))
            )
                return;

            // If this is a reply, verify the parent comment exists and belongs to the same task
            if (parentCommentId) {
                const parentComment =
                    await TaskCommentService.getCommentById(parentCommentId);
                if (!requireResource(parentComment, res, 'Parent comment'))
                    return;
                if (parentComment.parentTaskId !== taskId) {
                    return ResponseUtil.error(
                        res,
                        'Parent comment does not belong to this task',
                        400,
                        ErrorCode.VALIDATION_ERROR,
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
                ].filter((id) => id !== req.clerkUserId!);
                if (recipients.length > 0) {
                    triggerNotification(
                        'comment-added',
                        {
                            id: req.clerkUserId!,
                            name: getFullName(user),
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

            PmEmbeddingService.scheduleEmbed(
                newComment.id,
                'comment',
                user.organizationId!,
                {
                    id: newComment.id,
                    comment,
                    parentTaskId: taskId,
                    taskName: task.name,
                    projectName: proj?.name ?? '',
                    projectId,
                    organizationId: user.organizationId!,
                    createdById: user.id,
                    createdByName: getFullName(user),
                },
            );

            return ResponseUtil.success(res, newComment, 201);
        }
        catch (error) {
            return handleControllerError(res, error, 'create comment', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId,
            });
        }
    }

    /**
     * Get all comments for a task (returns parent comments with their replies)
     * GET /api/v1/projects/:projectId/tasks/:taskId/comments
     */
    static async getCommentsByTask(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            if (
                !(await requireProjectMemberOrOwner(
                    res,
                    projectId,
                    user.id,
                    'You do not have permission to view comments for this task',
                ))
            )
                return;

            const comments = await TaskCommentService.getCommentsByTask(taskId);

            return ResponseUtil.success(res, comments);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch comments', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId,
            });
        }
    }

    /**
     * Get a specific comment by ID
     * GET /api/v1/projects/:projectId/tasks/:taskId/comments/:id
     */
    static async getComment(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId, id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const comment = await TaskCommentService.getCommentById(id);
            if (!requireResource(comment, res, 'Comment')) return;

            if (comment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            if (
                !(await requireProjectMemberOrOwner(
                    res,
                    projectId,
                    user.id,
                    'You do not have permission to view this comment',
                ))
            )
                return;

            return ResponseUtil.success(res, comment);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch comment', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId,
                commentId: id,
            });
        }
    }

    /**
     * Update a comment
     * PATCH /api/v1/projects/:projectId/tasks/:taskId/comments/:id
     */
    static async updateComment(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId, id } = req.params;
        const { comment } = req.body;

        if (!comment) {
            return ResponseUtil.error(
                res,
                'Comment text is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!requireResource(existingComment, res, 'Comment')) return;

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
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
                    ErrorCode.FORBIDDEN,
                );
            }

            const updatedComment = await TaskCommentService.updateComment(
                id,
                { comment },
                { userId: user.id, organizationId: user.organizationId! },
            );

            PmEmbeddingService.scheduleEmbed(
                id,
                'comment',
                user.organizationId!,
                {
                    id,
                    comment,
                    parentTaskId: taskId,
                    taskName: task.name,
                    projectId,
                    organizationId: user.organizationId!,
                },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            return handleControllerError(res, error, 'update comment', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId,
                commentId: id,
            });
        }
    }

    /**
     * Delete a comment (and all replies if it's a parent comment)
     * DELETE /api/v1/projects/:projectId/tasks/:taskId/comments/:id
     */
    static async deleteComment(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId, id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!requireResource(existingComment, res, 'Comment')) return;

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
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
                    ErrorCode.FORBIDDEN,
                );
            }

            await TaskCommentService.deleteComment(id, {
                userId: user.id,
                organizationId: user.organizationId!,
            });

            PmEmbeddingService.scheduleDelete(
                id,
                'comment',
                user.organizationId!,
            );

            return ResponseUtil.success(res, {
                message: 'Comment deleted successfully',
            });
        }
        catch (error) {
            return handleControllerError(res, error, 'delete comment', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId,
                commentId: id,
            });
        }
    }

    /**
     * Set resolved status for a comment
     * PATCH /api/v1/projects/:projectId/tasks/:taskId/comments/:id/resolved
     */
    static async setResolvedStatus(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId, id } = req.params;
        const { resolved } = req.body;

        if (typeof resolved !== 'boolean') {
            return ResponseUtil.error(
                res,
                'Resolved status must be a boolean',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!requireResource(existingComment, res, 'Comment')) return;

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            if (
                !(await requireProjectMemberOrOwner(
                    res,
                    projectId,
                    user.id,
                    'Only project members and owners can resolve comments',
                ))
            )
                return;

            const updatedComment = await TaskCommentService.setResolvedStatus(
                id,
                resolved,
                user.id,
                { userId: user.id, organizationId: user.organizationId! },
            );

            PmEmbeddingService.scheduleEmbed(
                id,
                'comment',
                user.organizationId!,
                {
                    id,
                    isResolved: resolved,
                    parentTaskId: taskId,
                    taskName: task.name,
                    projectId,
                    organizationId: user.organizationId!,
                },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'set comment resolved status',
                {
                    clerkUserId: req.clerkUserId!,
                    projectId,
                    taskId,
                    commentId: id,
                },
            );
        }
    }

    /**
     * Link files to a comment
     * POST /api/v1/projects/:projectId/tasks/:taskId/comments/:id/files
     */
    static async linkFiles(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId, id } = req.params;
        const { documentIds } = req.body;

        if (!documentIds || !Array.isArray(documentIds)) {
            return ResponseUtil.error(
                res,
                'Document IDs must be an array',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!requireResource(existingComment, res, 'Comment')) return;

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            if (
                !(await requireProjectMemberOrOwner(
                    res,
                    projectId,
                    user.id,
                    'Only project members and owners can link files to comments',
                ))
            )
                return;

            const updatedComment = await TaskCommentService.linkFiles(
                id,
                documentIds,
                { userId: user.id, organizationId: user.organizationId! },
            );

            return ResponseUtil.success(res, updatedComment);
        }
        catch (error) {
            return handleControllerError(res, error, 'link files to comment', {
                clerkUserId: req.clerkUserId!,
                projectId,
                taskId,
                commentId: id,
            });
        }
    }

    /**
     * Unlink a file from a comment
     * DELETE /api/v1/projects/:projectId/tasks/:taskId/comments/:id/files/:documentId
     */
    static async unlinkFile(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId, id, documentId } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!requireResource(existingComment, res, 'Comment')) return;

            if (existingComment.parentTaskId !== taskId) {
                return ResponseUtil.error(
                    res,
                    'Comment does not belong to this task',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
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
                    ErrorCode.FORBIDDEN,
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
            return handleControllerError(
                res,
                error,
                'unlink file from comment',
                {
                    clerkUserId: req.clerkUserId!,
                    projectId,
                    taskId,
                    commentId: id,
                    documentId,
                },
            );
        }
    }

    /**
     * Toggle a reaction on a comment
     * POST /api/v1/projects/:projectId/tasks/:taskId/comments/:id/reactions
     */
    static async toggleReaction(req: ServiceAuthRequest, res: Response) {
        const { projectId, id } = req.params;
        const { emoji } = req.body;

        if (!emoji) {
            return ResponseUtil.error(
                res,
                'Emoji is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingComment = await TaskCommentService.getCommentById(id);
            if (!requireResource(existingComment, res, 'Comment')) return;

            // Verify project access
            if (
                !(await requireProjectMemberOrOwner(
                    res,
                    projectId,
                    user.id,
                    'Forbidden',
                ))
            )
                return;

            const result = await TaskCommentService.toggleReaction(
                id,
                user.id,
                emoji,
            );

            return ResponseUtil.success(res, result);
        }
        catch (error) {
            return handleControllerError(res, error, 'toggle reaction', {
                projectId,
                commentId: id,
            });
        }
    }
}
