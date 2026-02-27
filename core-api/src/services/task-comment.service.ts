import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateTaskCommentParams {
    comment: string;
    parentTaskId: string;
    parentCommentId?: string;
    createdById: string;
    linkedFileIds?: string[];
}

export interface UpdateTaskCommentParams {
    comment: string;
}

const COMMENT_USER_SELECT = {
    id: true,
    email: true,
    firstName: true,
    lastName: true,
};

const LINKED_FILES_SELECT = {
    id: true,
    filename: true,
    originalName: true,
    filesize: true,
    mimeType: true,
};

export class TaskCommentService {
    /**
     * Create a new comment (including replies)
     */
    static async createComment(params: CreateTaskCommentParams) {
        try {
            const comment = await prisma.taskComment.create({
                data: {
                    comment: params.comment,
                    parentTask: {
                        connect: { id: params.parentTaskId },
                    },
                    createdBy: {
                        connect: { id: params.createdById },
                    },
                    ...(params.parentCommentId && {
                        parentComment: {
                            connect: { id: params.parentCommentId },
                        },
                    }),
                    ...(params.linkedFileIds &&
                        params.linkedFileIds.length > 0 && {
                        linkedFiles: {
                            connect: params.linkedFileIds.map((id) => ({
                                id,
                            })),
                        },
                    }),
                },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                },
            });

            logger.info('Created new task comment', {
                commentId: comment.id,
                taskId: params.parentTaskId,
                parentCommentId: params.parentCommentId,
                createdById: params.createdById,
            });

            return comment;
        }
        catch (error) {
            logger.error('Error creating task comment', {
                error,
                params,
            });
            throw error;
        }
    }

    /**
     * Get a comment by ID (with its replies)
     */
    static async getCommentById(commentId: string) {
        try {
            const comment = await prisma.taskComment.findUnique({
                where: { id: commentId },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    resolvedBy: {
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reactions: {
                        include: {
                            user: {
                                select: {
                                    id: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                        },
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            createdBy: {
                                select: COMMENT_USER_SELECT,
                            },
                            resolvedBy: {
                                select: {
                                    id: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                            reactions: {
                                include: {
                                    user: {
                                        select: {
                                            id: true,
                                            firstName: true,
                                            lastName: true,
                                        },
                                    },
                                },
                            },
                            linkedFiles: {
                                select: LINKED_FILES_SELECT,
                            },
                        },
                        orderBy: {
                            createdAt: 'asc',
                        },
                    },
                },
            });

            return comment;
        }
        catch (error) {
            logger.error('Error fetching task comment', { error, commentId });
            throw error;
        }
    }

    /**
     * Get all parent comments for a task (with their replies)
     */
    static async getCommentsByTask(taskId: string) {
        try {
            const allComments = await prisma.taskComment.findMany({
                where: {
                    parentTaskId: taskId,
                },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    resolvedBy: {
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                    reactions: {
                        include: {
                            user: {
                                select: {
                                    id: true,
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                        },
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                },
                orderBy: {
                    createdAt: 'asc',
                },
            });

            // Build dictionary
            const commentMap: Record<string, any> = {};
            allComments.forEach(
                (comment: { id: string; parentCommentId: string | null }) => {
                    commentMap[comment.id] = { ...comment, replies: [] };
                },
            );

            // Build tree
            const rootComments: any[] = [];
            allComments.forEach(
                (comment: { id: string; parentCommentId: string | null }) => {
                    if (comment.parentCommentId) {
                        if (commentMap[comment.parentCommentId]) {
                            commentMap[comment.parentCommentId].replies.push(
                                commentMap[comment.id],
                            );
                        }
                    }
                    else {
                        rootComments.push(commentMap[comment.id]);
                    }
                },
            );

            // Sort root comments by newest first
            rootComments.sort(
                (a, b) =>
                    new Date(b.createdAt).getTime() -
                    new Date(a.createdAt).getTime(),
            );

            return rootComments;
        }
        catch (error) {
            logger.error('Error fetching task comments', { error, taskId });
            throw error;
        }
    }

    /**
     * Update a comment
     */
    static async updateComment(
        commentId: string,
        params: UpdateTaskCommentParams,
    ) {
        try {
            const comment = await prisma.taskComment.update({
                where: { id: commentId },
                data: {
                    comment: params.comment,
                },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            createdBy: {
                                select: COMMENT_USER_SELECT,
                            },
                            linkedFiles: {
                                select: LINKED_FILES_SELECT,
                            },
                        },
                        orderBy: {
                            createdAt: 'asc',
                        },
                    },
                },
            });

            logger.info('Updated task comment', { commentId, params });

            return comment;
        }
        catch (error) {
            logger.error('Error updating task comment', {
                error,
                commentId,
                params,
            });
            throw error;
        }
    }

    /**
     * Delete a comment (and all replies if it's a parent comment)
     */
    static async deleteComment(commentId: string) {
        try {
            await prisma.taskComment.delete({
                where: { id: commentId },
            });

            logger.info('Deleted task comment', { commentId });
        }
        catch (error) {
            logger.error('Error deleting task comment', { error, commentId });
            throw error;
        }
    }

    /**
     * Set resolved status for a comment
     */
    static async setResolvedStatus(
        commentId: string,
        resolved: boolean,
        userId: string,
    ) {
        try {
            const comment = await prisma.taskComment.update({
                where: { id: commentId },
                data: {
                    resolved,
                    resolvedById: resolved ? userId : null,
                },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            createdBy: {
                                select: COMMENT_USER_SELECT,
                            },
                            linkedFiles: {
                                select: LINKED_FILES_SELECT,
                            },
                        },
                        orderBy: {
                            createdAt: 'asc',
                        },
                    },
                },
            });

            logger.info('Set comment resolved status', { commentId, resolved });

            return comment;
        }
        catch (error) {
            logger.error('Error setting comment resolved status', {
                error,
                commentId,
                resolved,
            });
            throw error;
        }
    }

    /**
     * Link files to a comment
     */
    static async linkFiles(commentId: string, documentIds: string[]) {
        try {
            const comment = await prisma.taskComment.update({
                where: { id: commentId },
                data: {
                    linkedFiles: {
                        connect: documentIds.map((id) => ({ id })),
                    },
                },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            createdBy: {
                                select: COMMENT_USER_SELECT,
                            },
                            linkedFiles: {
                                select: LINKED_FILES_SELECT,
                            },
                        },
                        orderBy: {
                            createdAt: 'asc',
                        },
                    },
                },
            });

            logger.info('Linked files to comment', { commentId, documentIds });

            return comment;
        }
        catch (error) {
            logger.error('Error linking files to comment', {
                error,
                commentId,
                documentIds,
            });
            throw error;
        }
    }

    /**
     * Unlink a file from a comment
     */
    static async unlinkFile(commentId: string, documentId: string) {
        try {
            const comment = await prisma.taskComment.update({
                where: { id: commentId },
                data: {
                    linkedFiles: {
                        disconnect: { id: documentId },
                    },
                },
                include: {
                    createdBy: {
                        select: COMMENT_USER_SELECT,
                    },
                    linkedFiles: {
                        select: LINKED_FILES_SELECT,
                    },
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            createdBy: {
                                select: COMMENT_USER_SELECT,
                            },
                            linkedFiles: {
                                select: LINKED_FILES_SELECT,
                            },
                        },
                        orderBy: {
                            createdAt: 'asc',
                        },
                    },
                },
            });

            logger.info('Unlinked file from comment', {
                commentId,
                documentId,
            });

            return comment;
        }
        catch (error) {
            logger.error('Error unlinking file from comment', {
                error,
                commentId,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Toggle a reaction on a comment
     */
    static async toggleReaction(
        commentId: string,
        userId: string,
        emoji: string,
    ) {
        try {
            const existingReaction =
                await prisma.taskCommentReaction.findUnique({
                    where: {
                        commentId_userId_emoji: {
                            commentId,
                            userId,
                            emoji,
                        },
                    },
                });

            if (existingReaction) {
                await prisma.taskCommentReaction.delete({
                    where: { id: existingReaction.id },
                });
                logger.info('Removed reaction', { commentId, userId, emoji });
                return { action: 'removed' };
            }
            else {
                await prisma.taskCommentReaction.create({
                    data: {
                        commentId,
                        userId,
                        emoji,
                    },
                });
                logger.info('Added reaction', { commentId, userId, emoji });
                return { action: 'added' };
            }
        }
        catch (error) {
            logger.error('Error toggling reaction', {
                error,
                commentId,
                userId,
                emoji,
            });
            throw error;
        }
    }
}
