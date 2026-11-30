'use client';

import { useState, useCallback, useEffect } from 'react';
import { type Comment, type User, taskCommentApi } from '@/lib/api';
import { toast } from 'sonner';

// ─── Types ──────────────────────────────────────────────────────────────────────

interface CommentResponse {
    id: string;
    comment?: string;
    content?: string;
    postedAt?: string;
    createdAt: string;
    updatedAt?: string;
    createdBy?: User;
    postedByUser?: User;
    user?: User;
    resolved?: boolean;
    resolvedBy?: User;
    reactions?: Array<{
        id: string;
        emoji: string;
        userId: string;
        user: User;
        commentId: string;
        createdAt: string;
    }>;
    replies?: CommentResponse[];
    parentCommentId?: string;
}

interface UseTaskCommentsParams {
    taskId: string;
    projectId: string;
    getToken: () => Promise<string | null>;
    user: {
        id?: string;
        email?: string;
        firstName?: string;
        lastName?: string;
    } | null;
}

interface UseTaskCommentsReturn {
    comments: Comment[];
    setComments: React.Dispatch<React.SetStateAction<Comment[]>>;
    isLoadingComments: boolean;
    openCommentsCount: number;
    loadComments: (showLoading?: boolean) => Promise<void>;
    handleCreateComment: () => Promise<void>;
    newCommentContent: string;
    setNewCommentContent: React.Dispatch<React.SetStateAction<string>>;
    isNewCommentEmpty: boolean;
    setIsNewCommentEmpty: React.Dispatch<React.SetStateAction<boolean>>;
    isCreatingThread: boolean;
    setIsCreatingThread: React.Dispatch<React.SetStateAction<boolean>>;
    clearNewThread: () => void;
}

// ─── Helpers ────────────────────────────────────────────────────────────────────

function transformComment(c: CommentResponse): Comment {
    return {
        id: c.id,
        comment: c.comment || c.content || '',
        createdAt: c.postedAt || c.createdAt,
        updatedAt: c.updatedAt || c.createdAt,
        user: c.createdBy || c.postedByUser || c.user || { id: '', email: '' },
        resolved: c.resolved ?? false,
        resolvedBy: c.resolvedBy,
        reactions:
            c.reactions?.map((r) => ({
                id: r.id,
                emoji: r.emoji,
                userId: r.userId,
                user: r.user,
                commentId: r.commentId,
                createdAt: r.createdAt,
            })) || [],
        replies: c.replies?.map(transformComment) || [],
        parentId: c.parentCommentId,
    };
}

// ─── Hook ───────────────────────────────────────────────────────────────────────

export function useTaskComments({
    taskId,
    projectId,
    getToken,
    user,
}: UseTaskCommentsParams): UseTaskCommentsReturn {
    const [comments, setComments] = useState<Comment[]>([]);
    const [isLoadingComments, setIsLoadingComments] = useState(false);
    const [newCommentContent, setNewCommentContent] = useState('');
    const [isNewCommentEmpty, setIsNewCommentEmpty] = useState(true);
    const [isCreatingThread, setIsCreatingThread] = useState(false);

    const openCommentsCount = comments.filter((c) => !c.resolved).length;

    const loadComments = useCallback(
        async (showLoading = false) => {
            try {
                if (showLoading) setIsLoadingComments(true);
                const token = await getToken();
                if (!token) return;

                const response = await taskCommentApi.getCommentsByTask(
                    token,
                    projectId,
                    taskId,
                );

                const commentsData = (response.data ||
                    []) as unknown as CommentResponse[];

                const transformedComments: Comment[] = Array.isArray(
                    commentsData,
                )
                    ? commentsData.map(transformComment)
                    : [];

                setComments(transformedComments);
            } catch (error) {
                console.error('Failed to load comments:', error);
            } finally {
                if (showLoading) setIsLoadingComments(false);
            }
        },
        [getToken, projectId, taskId],
    );

    // Load comments on mount / when dependencies change
    useEffect(() => {
        loadComments(true);
    }, [loadComments]);

    const clearNewThread = useCallback(() => {
        setIsNewCommentEmpty(true);
        setNewCommentContent('');
        setIsCreatingThread(false);
    }, []);

    const handleCreateComment = useCallback(async () => {
        if (isNewCommentEmpty) return;

        const content = newCommentContent;
        const optimisticId = `optimistic-${Date.now()}`;
        const optimisticComment: Comment = {
            id: optimisticId,
            comment: content,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            user: {
                id: user?.id ?? '',
                email: user?.email ?? '',
                firstName: user?.firstName,
                lastName: user?.lastName,
            },
            resolved: false,
            replies: [],
            reactions: [],
        };

        // Update UI immediately
        setComments((prev) => [...prev, optimisticComment]);
        setIsNewCommentEmpty(true);
        setNewCommentContent('');
        setIsCreatingThread(false);

        try {
            const token = await getToken();
            if (!token) {
                setComments((prev) =>
                    prev.filter((c) => c.id !== optimisticId),
                );
                toast.error('Authentication required');
                return;
            }
            const result = await taskCommentApi.createComment(
                token,
                projectId,
                taskId,
                { comment: content },
            );
            // Swap the optimistic comment with the real server data
            const server = result.data as
                | (Comment & { createdBy?: User })
                | undefined;
            if (server?.id) {
                setComments((prev) =>
                    prev.map((c) =>
                        c.id === optimisticId
                            ? {
                                  ...c,
                                  id: server.id,
                                  createdAt: server.createdAt || c.createdAt,
                                  updatedAt: server.updatedAt || c.updatedAt,
                                  user: server.createdBy || c.user,
                              }
                            : c,
                    ),
                );
            } else {
                loadComments();
            }
        } catch (error) {
            setComments((prev) => prev.filter((c) => c.id !== optimisticId));
            console.error('Failed to create comment:', error);
            toast.error('Failed to start thread');
        }
    }, [
        isNewCommentEmpty,
        newCommentContent,
        user,
        getToken,
        projectId,
        taskId,
        loadComments,
    ]);

    return {
        comments,
        setComments,
        isLoadingComments,
        openCommentsCount,
        loadComments,
        handleCreateComment,
        newCommentContent,
        setNewCommentContent,
        isNewCommentEmpty,
        setIsNewCommentEmpty,
        isCreatingThread,
        setIsCreatingThread,
        clearNewThread,
    };
}
