import { prisma } from '../lib/prisma';
import logger from '../utils/logger';

export interface CreateTaskCommentParams {
    comment: string;
    parentTaskId: string;
    parentCommentId?: string;
    postedBy: string;
    linkedFileIds?: string[];
}

export interface UpdateTaskCommentParams {
    comment: string;
}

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
                    postedByUser: {
                        connect: { id: params.postedBy },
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
                    postedByUser: {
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
                postedBy: params.postedBy,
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
                    postedByUser: {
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
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            postedByUser: {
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
                            postedAt: 'asc',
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
            const comments = await prisma.taskComment.findMany({
                where: {
                    parentTaskId: taskId,
                    parentCommentId: null, // Only get parent comments
                },
                include: {
                    postedByUser: {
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
                    replies: {
                        include: {
                            postedByUser: {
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
                            postedAt: 'asc',
                        },
                    },
                },
                orderBy: {
                    postedAt: 'desc',
                },
            });

            return comments;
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
                    postedByUser: {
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
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            postedByUser: {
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
                            postedAt: 'asc',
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
            // The cascade delete will handle replies automatically due to onDelete: Cascade in schema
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
    static async setResolvedStatus(commentId: string, resolved: boolean) {
        try {
            const comment = await prisma.taskComment.update({
                where: { id: commentId },
                data: {
                    resolved,
                },
                include: {
                    postedByUser: {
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
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            postedByUser: {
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
                            postedAt: 'asc',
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
                    postedByUser: {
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
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            postedByUser: {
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
                            postedAt: 'asc',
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
                    postedByUser: {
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
                    parentComment: {
                        select: {
                            id: true,
                            comment: true,
                        },
                    },
                    replies: {
                        include: {
                            postedByUser: {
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
                            postedAt: 'asc',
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
}
