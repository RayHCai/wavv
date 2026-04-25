'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
    ArrowLeft,
    MoreVertical,
    Upload,
    FileText,
    Check,
    Edit2,
    Trash2,
    Copy,
    Paperclip,
    SlidersHorizontal,
    ArrowUp,
    CheckCircle2,
    CircleDot,
    Lock,
    Send,
    RefreshCw,
    Bell,
    X,
    XCircle,
    Link2,
    Library,
    Search,
    Activity,
    UserCheck,
    Bot,
    PanelRightClose,
    PanelRightOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EditTaskDialog } from '@/components/dialogs/EditTaskDialog';
import { AgentTaskPanel } from '@/components/tasks/AgentTaskPanel';
import {
    RichCommentEditor,
    CommentThread,
    type RichEditorHandle,
} from '@/components/tasks/TaskCommentSection';
import { TaskApprovalPanel } from '@/components/tasks/TaskApprovalPanel';
import { cn } from '@/lib/utils';
import {
    type Task,
    type Comment,
    type User,
    type CustomField,
    type Document,
    taskApi,
    taskCommentApi,
    approvalApi,
    documentApi,
} from '@/lib/api';
import { useUser } from '@/contexts/UserContext';
import { format } from 'date-fns';
import { useAuth } from '@clerk/nextjs';
import { toast } from 'sonner';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import Link from 'next/link';
import { Input } from '@/components/ui/input';
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
} from '@/components/ui/sheet';
import { useDocumentViewer } from '@/contexts/DocumentViewerContext';
import { useDialogState } from '@/hooks/useDialogState';
import { formatRelativeTime, ordinal } from '@/lib/dateUtils';

function approvalStatusLabel(
    status: string,
    reviewerIndex: number,
    totalSteps: number,
): string {
    if (status === 'IN_PREPARATION') return 'In Preparation';
    if (status === 'COMPLETED') return 'Complete';
    if (status === 'IN_REVIEW') {
        const level = reviewerIndex; // index 1 = 1st level, etc.
        if (totalSteps <= 1) return 'Under Review';
        return `${level}${ordinal(level)} Level Review`;
    }
    return status;
}

// ─── Props ─────────────────────────────────────────────────────────────────────
interface TaskDetailViewProps {
    task: Task;
    onBack: () => void;
    onUpdate?: () => void;
    onDelete?: () => void;
    workspaceName?: string;
    workspaceId?: string;
    workspaceSlug?: string;
    projectName?: string;
    projectId?: string;
    projectSlug?: string;
    customFields?: CustomField[];
    projectMembers?: User[];
    workspaceMembers?: User[];
    isProjectOwner?: boolean;
    isProjectLocked?: boolean;
}

// ─── TaskDetailView ────────────────────────────────────────────────────────────
export function TaskDetailView({
    task,
    onBack,
    onUpdate,
    onDelete,
    workspaceName: _workspaceName,
    workspaceId: _workspaceId,
    workspaceSlug: _workspaceSlug,
    projectName,
    projectId,
    projectSlug,
    customFields = [],
    projectMembers = [],
    workspaceMembers = [],
    isProjectOwner = false,
    isProjectLocked = false,
}: TaskDetailViewProps) {
    const { getToken } = useAuth();
    const { user } = useUser();
    const { openDocument, getOrFetchDownloadUrl } = useDocumentViewer();
    const orgPrefix = user?.organization?.name
        ? user.organization.name
              .replace(/[^a-zA-Z]/g, '')
              .slice(0, 3)
              .toUpperCase() || 'TSK'
        : 'TSK';
    const formatTaskId = (taskNumber: number | null | undefined) =>
        taskNumber !== null && taskNumber !== undefined
            ? `${orgPrefix}-${String(taskNumber).padStart(3, '0')}`
            : null;
    const formattedTaskId = formatTaskId(task.taskNumber);
    const [comments, setComments] = useState<Comment[]>([]);
    const openCommentsCount = comments.filter((c) => !c.resolved).length;
    const [isLoadingComments, setIsLoadingComments] = useState(false);
    const dialogs = useDialogState();
    const [isUploading, setIsUploading] = useState(false);
    const [stagedFiles, setStagedFiles] = useState<File[]>([]);
    const [linkedFiles, setLinkedFiles] = useState<Document[]>(
        task.linkedFiles ?? [],
    );
    const [orgDocuments, setOrgDocuments] = useState<Document[]>([]);
    const [isLoadingOrgDocs, setIsLoadingOrgDocs] = useState(false);
    const [docSearch, setDocSearch] = useState('');
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [newCommentContent, setNewCommentContent] = useState('');
    const [isNewCommentEmpty, setIsNewCommentEmpty] = useState(true);
    const [isCreatingThread, setIsCreatingThread] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isApprovalLoading, setIsApprovalLoading] = useState(false);
    const [localApprovalStatus, setLocalApprovalStatus] = useState<
        Task['approvalStatus'] | null
    >(null);
    const [fetchedApprovalChain, setFetchedApprovalChain] = useState<
        Task['approvalChain'] | undefined
    >(task.approvalChain);
    const effectiveApprovalStatus =
        localApprovalStatus ?? task.approvalStatus ?? 'IN_PREPARATION';
    const newThreadInputRef = useRef<RichEditorHandle>(null);
    const threadStateBeforeUpload = useRef(false);

    // Merged, deduped list of users that can be @mentioned in comments
    const mentionableUsers = useMemo(() => {
        const seen = new Set<string>();
        return [...workspaceMembers, ...projectMembers].filter((u) => {
            if (seen.has(u.id)) return false;
            seen.add(u.id);
            return true;
        });
    }, [workspaceMembers, projectMembers]);

    // ── Attachment handlers ───────────────────────────────────────────────────
    const addStagedFiles = (files: File[]) => {
        setStagedFiles((prev) => {
            const existingNames = new Set(prev.map((f) => f.name));
            const newFiles = files.filter((f) => !existingNames.has(f.name));
            return [...prev, ...newFiles];
        });
    };

    const removeStagedFile = (index: number) => {
        setStagedFiles((prev) => prev.filter((_, i) => i !== index));
    };

    const handleUploadStagedFiles = async () => {
        if (!user?.organizationId || !projectId || stagedFiles.length === 0)
            return;
        setIsUploading(true);
        let successCount = 0;
        try {
            const token = await getToken();
            if (!token) return;
            for (const file of stagedFiles) {
                try {
                    const documentId = await documentApi.uploadForTask(
                        token,
                        user.organizationId,
                        file,
                    );
                    const result = await taskApi.attachFile(
                        token,
                        projectId,
                        task.id,
                        documentId,
                    );
                    if (result.data)
                        setLinkedFiles(result.data.linkedFiles ?? []);
                    successCount++;
                } catch {
                    toast.error(`Failed to upload ${file.name}`);
                }
            }
            if (successCount > 0) {
                setStagedFiles([]);
                dialogs.closeUpload();
            }
        } catch {
            toast.error('Failed to upload files');
        } finally {
            setIsUploading(false);
        }
    };

    const handleRemoveFile = async (documentId: string) => {
        if (!projectId) return;
        const prev = linkedFiles;
        setLinkedFiles((f) => f.filter((d) => d.id !== documentId));
        try {
            const token = await getToken();
            if (!token) {
                setLinkedFiles(prev);
                return;
            }
            await taskApi.removeFile(token, projectId, task.id, documentId);
        } catch {
            setLinkedFiles(prev);
            toast.error('Failed to remove file');
        }
    };

    const handleOpenFile = async (documentId: string, fileName: string) => {
        try {
            const token = await getToken();
            if (!token) return;
            const result = await getOrFetchDownloadUrl(token, documentId);
            if (result.signedS3Url) {
                openDocument(
                    documentId,
                    fileName,
                    result.signedS3Url,
                    undefined,
                    result.sharepointWebUrl,
                );
            }
        } catch {
            toast.error('Failed to open file');
        }
    };

    const handleOpenLinkDoc = async () => {
        setDocSearch('');
        dialogs.openLinkDoc();
        if (orgDocuments.length > 0) return;
        if (!user?.organizationId) return;
        setIsLoadingOrgDocs(true);
        try {
            const token = await getToken();
            if (!token) return;
            const result = await documentApi.listForOrganization(
                token,
                user.organizationId,
            );
            setOrgDocuments(result.data?.documents ?? []);
        } catch {
            toast.error('Failed to load documents');
        } finally {
            setIsLoadingOrgDocs(false);
        }
    };

    const handleLinkDocument = async (doc: Document) => {
        if (!projectId) return;
        if (linkedFiles.some((f) => f.id === doc.id)) return;
        setLinkedFiles((prev) => [...prev, doc]);
        try {
            const token = await getToken();
            if (!token) return;
            await taskApi.attachFile(token, projectId, task.id, doc.id);
        } catch {
            setLinkedFiles((prev) => prev.filter((f) => f.id !== doc.id));
            toast.error('Failed to link document');
        }
    };

    // ── Approval workflow derived values ──────────────────────────────────────
    // Per-task chain: prefer fetched chain (individual task endpoint) over list-level prop
    const approvalChain = fetchedApprovalChain ?? task.approvalChain ?? [];
    // Reviewer-only entries (excludes PREPARER — which is display-only), sorted by stepOrder
    const reviewerChain = approvalChain
        .filter((e) => e.role === 'REVIEWER')
        .sort((a, b) => (a.stepOrder ?? 0) - (b.stepOrder ?? 0));
    // Task is locked for editing when project is locked, under review, or completed
    const isLocked =
        isProjectLocked ||
        effectiveApprovalStatus === 'IN_REVIEW' ||
        effectiveApprovalStatus === 'COMPLETED';

    // ── Role-aware approval action logic ──────────────────────────────────────
    const preparerEntry = approvalChain.find((e) => e.role === 'PREPARER');
    // The reviewer whose turn it currently is (1-based currentStepIndex → 0-based reviewerChain)
    const activeReviewerEntry =
        effectiveApprovalStatus === 'IN_REVIEW' && task.currentStepIndex > 0
            ? reviewerChain[task.currentStepIndex - 1]
            : null;
    const isCurrentUserPreparer =
        !!preparerEntry?.user && preparerEntry.user.id === user?.id;
    const isCurrentUserActiveReviewer =
        !!activeReviewerEntry?.user && activeReviewerEntry.user.id === user?.id;
    // Only the assigned preparer can submit from IN_PREPARATION (not when project is locked)
    const canSubmit =
        !isProjectLocked &&
        effectiveApprovalStatus === 'IN_PREPARATION' &&
        isCurrentUserPreparer;
    // Active reviewer can forward to next reviewer (not the last step)
    const isLastReviewerStep =
        task.currentStepIndex >= reviewerChain.length &&
        reviewerChain.length > 0;
    const canForward =
        !isProjectLocked && isCurrentUserActiveReviewer && !isLastReviewerStep;
    // Only the last reviewer can approve (which completes the task)
    const canApprove =
        !isProjectLocked && isCurrentUserActiveReviewer && isLastReviewerStep;
    const hasUnresolvedComments = canApprove && openCommentsCount > 0;
    const canReject = !isProjectLocked && isCurrentUserActiveReviewer;
    // Only the final reviewer or project owner can reopen a completed task
    const isFinalReviewer =
        reviewerChain.length > 0 &&
        !!reviewerChain[reviewerChain.length - 1]?.user &&
        reviewerChain[reviewerChain.length - 1].user!.id === user?.id;
    const canReopen =
        !isProjectLocked &&
        effectiveApprovalStatus === 'COMPLETED' &&
        (isProjectOwner || isFinalReviewer);

    // Name inline edit state
    const [nameValue, setNameValue] = useState(task.name);
    const [isEditingName, setIsEditingName] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);

    // Description inline edit state
    const [descValue, setDescValue] = useState(task.description || '');
    const [isEditingDesc, setIsEditingDesc] = useState(false);
    const descRef = useRef<HTMLTextAreaElement>(null);

    // Watch/notify state
    const [isWatching, setIsWatching] = useState(false);
    const [isPropertiesSidebarOpen, setIsPropertiesSidebarOpen] =
        useState(true);

    // ── Activity items derived from task data ──────────────────────────────────
    const activityItems = useMemo(() => {
        const items: Array<{
            id: string;
            type: 'created' | 'assigned' | 'field';
            text: string;
            timestamp: string;
        }> = [];

        items.push({
            id: 'created',
            type: 'created',
            text: 'Task was created',
            timestamp: task.createdAt,
        });

        const preparers = (task.approvalChain ?? [])
            .filter((e) => e.role === 'PREPARER' && e.user)
            .map((e) => e.user!);
        if (preparers.length > 0) {
            const names = preparers
                .map(
                    (p) =>
                        [p.firstName, p.lastName].filter(Boolean).join(' ') ||
                        p.email,
                )
                .join(', ');
            items.push({
                id: 'preparers',
                type: 'assigned',
                text: `Assigned to ${names}`,
                timestamp: task.createdAt,
            });
        }

        const reviewers = (task.approvalChain ?? [])
            .filter((e) => e.role === 'REVIEWER' && e.user)
            .map((e) => e.user!);
        if (reviewers.length > 0) {
            const names = reviewers
                .map(
                    (r) =>
                        [r.firstName, r.lastName].filter(Boolean).join(' ') ||
                        r.email,
                )
                .join(', ');
            items.push({
                id: 'reviewers',
                type: 'assigned',
                text: `${names} added as reviewers`,
                timestamp: task.createdAt,
            });
        }

        task.customFieldValues
            ?.filter((cfv) => cfv.value)
            .forEach((cfv) => {
                let displayValue = cfv.value;
                if (cfv.customField.dataType === 'DATE') {
                    try {
                        displayValue = format(
                            new Date(cfv.value),
                            'MMM d, yyyy',
                        );
                    } catch {
                        /* keep as-is */
                    }
                } else if (cfv.customField.dataType === 'USER') {
                    const allMembers = [...projectMembers, ...workspaceMembers];
                    const member = allMembers.find((m) => m.id === cfv.value);
                    if (member) {
                        displayValue =
                            [member.firstName, member.lastName]
                                .filter(Boolean)
                                .join(' ') || member.email;
                    }
                }
                items.push({
                    id: `cfv-${cfv.id}`,
                    type: 'field',
                    text: `Set ${cfv.customField.name} to ${displayValue}`,
                    timestamp: task.updatedAt,
                });
            });

        return items;
    }, [task, projectMembers, workspaceMembers]);

    const handleSaveDescription = async (value: string) => {
        const trimmed = value.trim();
        if (trimmed === (task.description || '')) {
            setIsEditingDesc(false);
            return;
        }
        try {
            const token = await getToken();
            if (!token) return;
            await taskApi.updateTask(token, task.projectId, task.id, {
                description: trimmed,
            });
            toast.success('Description updated');
        } catch {
            toast.error('Failed to update description');
            setDescValue(task.description || '');
        } finally {
            setIsEditingDesc(false);
        }
    };

    const handleSaveName = async (value: string) => {
        const trimmed = value.trim();
        if (!trimmed) {
            setNameValue(task.name);
            setIsEditingName(false);
            return;
        }
        if (trimmed === task.name) {
            setIsEditingName(false);
            return;
        }
        try {
            const token = await getToken();
            if (!token) return;
            await taskApi.updateTask(token, task.projectId, task.id, {
                name: trimmed,
            });
            toast.success('Task renamed');
        } catch {
            toast.error('Failed to rename task');
            setNameValue(task.name);
        } finally {
            setIsEditingName(false);
        }
    };

    const loadComments = useCallback(
        async (showLoading = false) => {
            try {
                if (showLoading) setIsLoadingComments(true);
                const token = await getToken();
                if (!token) return;

                const response = await taskCommentApi.getCommentsByTask(
                    token,
                    task.projectId,
                    task.id,
                );

                const commentsData = (response.data ||
                    []) as unknown as CommentResponse[];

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

                const transformComment = (c: CommentResponse): Comment => ({
                    id: c.id,
                    comment: c.comment || c.content || '',
                    createdAt: c.postedAt || c.createdAt,
                    updatedAt: c.updatedAt || c.createdAt,
                    user: c.createdBy ||
                        c.postedByUser ||
                        c.user || { id: '', email: '' },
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
                });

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
        [getToken, task.projectId, task.id],
    );

    useEffect(() => {
        loadComments(true);
    }, [loadComments]);

    // Reset local approval status when server data arrives
    useEffect(() => {
        setLocalApprovalStatus(null);
    }, [task.approvalStatus]);

    // Fetch full task detail (including approvalChain) on mount / task change.
    // The list endpoint may omit approvalChain, so we fetch the individual task.
    useEffect(() => {
        // Reset to prop value when switching tasks
        setFetchedApprovalChain(task.approvalChain);

        let cancelled = false;
        const fetchFullTask = async () => {
            try {
                const token = await getToken();
                if (!token || cancelled) return;
                const res = await taskApi.getTask(
                    token,
                    task.projectId,
                    task.id,
                );
                if (!cancelled && res.data?.approvalChain) {
                    setFetchedApprovalChain(res.data.approvalChain);
                }
            } catch {
                // keep whatever we already have from the prop
            }
        };
        // Only fetch if approvalChain is missing from the prop
        if (!task.approvalChain || task.approvalChain.length === 0) {
            fetchFullTask();
        }
        return () => {
            cancelled = true;
        };
    }, [task.id, task.projectId]);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            try {
                const token = await getToken();
                if (!token || cancelled) return;
                const res = await taskApi.getWatchStatus(
                    token,
                    task.projectId,
                    task.id,
                );
                if (!cancelled && res.data) setIsWatching(res.data.watching);
            } catch {
                // endpoint may not be available yet
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [task.id, task.projectId]);

    const handleDeleteTask = async () => {
        try {
            setIsSubmitting(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            await taskApi.deleteTask(token, task.projectId, task.id);
            toast.success('Task deleted successfully');
            dialogs.closeDelete();
            onDelete?.();
            onBack();
        } catch (error) {
            console.error('Failed to delete task:', error);
            toast.error('Failed to delete task');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCopyTask = async () => {
        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            await taskApi.copyTask(token, task.projectId, task.id);
            toast.success('Task copied successfully');
            onUpdate?.();
        } catch (error) {
            console.error('Failed to copy task:', error);
            toast.error('Failed to copy task');
        }
    };

    const handleSubmitTask = async () => {
        const prevStatus = task.approvalStatus;
        setLocalApprovalStatus('IN_REVIEW');
        try {
            setIsApprovalLoading(true);
            const token = await getToken();
            if (!token) {
                setLocalApprovalStatus(prevStatus);
                return;
            }
            await approvalApi.submitTask(token, task.projectId, task.id);
            const nextStatus =
                reviewerChain.length === 0 ||
                task.currentStepIndex >= reviewerChain.length
                    ? 'Complete'
                    : `${task.currentStepIndex + 1}${ordinal(task.currentStepIndex + 1)} Level Review`;
            toast.success(`Task submitted — now at ${nextStatus}`);
            onUpdate?.();
        } catch (error) {
            console.error('Failed to submit task:', error);
            setLocalApprovalStatus(prevStatus);
            toast.error(
                error instanceof Error
                    ? error.message
                    : 'Failed to submit task',
            );
        } finally {
            setIsApprovalLoading(false);
        }
    };

    const handleRejectTask = async (note?: string) => {
        const prevStatus = task.approvalStatus;
        setLocalApprovalStatus('IN_PREPARATION');
        dialogs.closeReject();
        try {
            setIsApprovalLoading(true);
            const token = await getToken();
            if (!token) {
                setLocalApprovalStatus(prevStatus);
                return;
            }
            await approvalApi.rejectTask(token, task.projectId, task.id, note);
            toast.success('Task returned for revision');
            onUpdate?.();
        } catch (error) {
            console.error('Failed to reject task:', error);
            setLocalApprovalStatus(prevStatus);
            toast.error(
                error instanceof Error
                    ? error.message
                    : 'Failed to reject task',
            );
        } finally {
            setIsApprovalLoading(false);
        }
    };

    const handleReopenTask = async () => {
        const prevStatus = task.approvalStatus;
        setLocalApprovalStatus('IN_PREPARATION');
        try {
            setIsApprovalLoading(true);
            const token = await getToken();
            if (!token) {
                setLocalApprovalStatus(prevStatus);
                return;
            }
            await approvalApi.reopenTask(token, task.projectId, task.id);
            toast.success('Task reopened');
            onUpdate?.();
        } catch (error) {
            console.error('Failed to reopen task:', error);
            setLocalApprovalStatus(prevStatus);
            toast.error(
                error instanceof Error
                    ? error.message
                    : 'Failed to reopen task',
            );
        } finally {
            setIsApprovalLoading(false);
        }
    };

    const handleCreateComment = async () => {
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
        newThreadInputRef.current?.clear();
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
            await taskCommentApi.createComment(token, task.projectId, task.id, {
                comment: content,
            });
            loadComments();
        } catch (error) {
            setComments((prev) => prev.filter((c) => c.id !== optimisticId));
            console.error('Failed to create comment:', error);
            toast.error('Failed to start thread');
        }
    };

    return (
        <div className="flex flex-col h-full bg-white animate-in fade-in slide-in-from-bottom-4 duration-300">
            {/* ── Sticky Header — Linear style ────────────────────────────── */}
            <div className="sticky top-0 z-10 bg-white border-b border-[#e4e4e7] px-5 py-1.5 flex items-center justify-between shrink-0">
                {/* Breadcrumb */}
                <div className="flex items-center gap-2 text-[13px] text-[#a1a1aa] min-w-0">
                    <button
                        onClick={onBack}
                        className="hover:bg-[#f4f4f5] text-[#a1a1aa] hover:text-[#1a1a2e] p-1 rounded-md transition-colors cursor-pointer shrink-0"
                    >
                        <ArrowLeft className="h-4 w-4" />
                    </button>
                    <Link
                        href="/all-projects"
                        className="hover:text-[#1a1a2e] transition-colors cursor-pointer shrink-0"
                    >
                        Projects
                    </Link>
                    <span className="text-[#d4d4d8]">&gt;</span>
                    {projectId || task.projectId ? (
                        <Link
                            href={`/projects/${projectSlug ?? projectId ?? task.projectId}`}
                            className="hover:text-[#1a1a2e] transition-colors cursor-pointer shrink-0"
                        >
                            {projectName ||
                                task.project?.description ||
                                'Project'}
                        </Link>
                    ) : (
                        <span>
                            {projectName ||
                                task.project?.description ||
                                'Project'}
                        </span>
                    )}
                    <span className="text-[#d4d4d8]">&gt;</span>
                    <span className="text-[#71717a] font-medium truncate">
                        {formattedTaskId && (
                            <span className="font-mono mr-1.5">
                                {formattedTaskId}
                            </span>
                        )}
                        {task.name}
                    </span>
                </div>
                {/* Header actions — approval buttons + more */}
                <div className="flex items-center gap-1.5 shrink-0">
                    {canForward && (
                        <Button
                            size="sm"
                            className="cursor-pointer bg-[var(--accent-500)] hover:bg-[#4a6f8a] text-white h-7 text-[12px]"
                            onClick={handleSubmitTask}
                            disabled={isApprovalLoading}
                        >
                            <Send className="h-3 w-3 mr-1.5" />
                            Forward
                        </Button>
                    )}
                    {canApprove && (
                        <Button
                            size="sm"
                            className="cursor-pointer bg-green-600 hover:bg-green-700 text-white h-7 text-[12px] disabled:opacity-50"
                            onClick={handleSubmitTask}
                            disabled={
                                isApprovalLoading || hasUnresolvedComments
                            }
                            title={
                                hasUnresolvedComments
                                    ? `Resolve all ${openCommentsCount} comment thread${openCommentsCount > 1 ? 's' : ''} before approving`
                                    : undefined
                            }
                        >
                            <CheckCircle2 className="h-3 w-3 mr-1.5" />
                            Approve
                        </Button>
                    )}
                    {hasUnresolvedComments && (
                        <span className="text-[11px] text-amber-600">
                            {openCommentsCount} unresolved
                        </span>
                    )}
                    {canReject && (
                        <Button
                            size="sm"
                            variant="outline"
                            className="cursor-pointer border-red-200 text-red-600 hover:bg-red-50 h-7 text-[12px]"
                            onClick={() => dialogs.openReject()}
                            disabled={isApprovalLoading}
                        >
                            <XCircle className="h-3 w-3 mr-1.5" />
                            Reject
                        </Button>
                    )}
                    {canReopen && (
                        <Button
                            size="sm"
                            variant="outline"
                            className="cursor-pointer h-7 text-[12px]"
                            onClick={handleReopenTask}
                            disabled={isApprovalLoading}
                        >
                            <RefreshCw className="h-3 w-3 mr-1.5" />
                            Reopen
                        </Button>
                    )}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 cursor-pointer hover:bg-[#f4f4f5]"
                            >
                                <MoreVertical className="h-4 w-4 text-[#a1a1aa]" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem
                                onClick={() => dialogs.openEdit()}
                                disabled={isLocked}
                            >
                                <Edit2 className="h-4 w-4 mr-2" />
                                Edit Task
                                {isLocked && (
                                    <Lock className="h-3 w-3 ml-auto text-[#a1a1aa]" />
                                )}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={handleCopyTask}>
                                <Copy className="h-4 w-4 mr-2" />
                                Copy Task
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={async () => {
                                    const token = await getToken();
                                    if (!token) return;
                                    setIsWatching((w) => !w);
                                    try {
                                        const res = await taskApi.toggleWatch(
                                            token,
                                            task.projectId,
                                            task.id,
                                        );
                                        if (res.data)
                                            setIsWatching(res.data.watching);
                                    } catch {
                                        setIsWatching((w) => !w);
                                        toast.error(
                                            'Failed to update notifications',
                                        );
                                    }
                                }}
                            >
                                <Bell
                                    className={cn(
                                        'h-4 w-4 mr-2',
                                        isWatching && 'fill-current',
                                    )}
                                />
                                {isWatching ? 'Watching' : 'Notify'}
                            </DropdownMenuItem>
                            {canSubmit && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={handleSubmitTask}
                                        disabled={isApprovalLoading}
                                    >
                                        <Send className="h-4 w-4 mr-2" />
                                        Submit for Review
                                    </DropdownMenuItem>
                                </>
                            )}
                            {canForward && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={handleSubmitTask}
                                        disabled={isApprovalLoading}
                                    >
                                        <Send className="h-4 w-4 mr-2" />
                                        Forward
                                    </DropdownMenuItem>
                                </>
                            )}
                            {canApprove && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={handleSubmitTask}
                                        disabled={
                                            isApprovalLoading ||
                                            hasUnresolvedComments
                                        }
                                        className="text-green-600 focus:text-green-600"
                                    >
                                        <CheckCircle2 className="h-4 w-4 mr-2" />
                                        {hasUnresolvedComments
                                            ? `Approve (${openCommentsCount} unresolved)`
                                            : 'Approve'}
                                    </DropdownMenuItem>
                                </>
                            )}
                            {canReject && (
                                <DropdownMenuItem
                                    onClick={() => dialogs.openReject()}
                                    disabled={isApprovalLoading}
                                    className="text-red-600 focus:text-red-600"
                                >
                                    <XCircle className="h-4 w-4 mr-2" />
                                    Reject
                                </DropdownMenuItem>
                            )}
                            {canReopen && (
                                <DropdownMenuItem
                                    onClick={handleReopenTask}
                                    disabled={isApprovalLoading}
                                >
                                    <RefreshCw className="h-4 w-4 mr-2" />
                                    Reopen Task
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => dialogs.openAgentPanel()}
                            >
                                <Bot className="h-4 w-4 mr-2" />
                                Run Agent
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => {
                                    const url = `${window.location.origin}${window.location.pathname}?task=${task.slug ?? task.id}`;
                                    navigator.clipboard
                                        .writeText(url)
                                        .then(() =>
                                            toast.success(
                                                'Link copied to clipboard',
                                            ),
                                        );
                                }}
                            >
                                <Link2 className="h-4 w-4 mr-2" />
                                Share Link
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => dialogs.openActivityLog()}
                            >
                                <Activity className="h-4 w-4 mr-2" />
                                Activity Log
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => dialogs.openDelete()}
                                className="text-destructive focus:text-destructive"
                            >
                                <Trash2 className="h-4 w-4 mr-2" />
                                Delete Task
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 cursor-pointer hover:bg-[#f4f4f5]"
                        onClick={() => setIsPropertiesSidebarOpen((o) => !o)}
                        title={
                            isPropertiesSidebarOpen
                                ? 'Hide properties'
                                : 'Show properties'
                        }
                    >
                        {isPropertiesSidebarOpen ? (
                            <PanelRightClose className="h-4 w-4 text-[#a1a1aa]" />
                        ) : (
                            <PanelRightOpen className="h-4 w-4 text-[#a1a1aa]" />
                        )}
                    </Button>
                </div>
            </div>

            {/* ── Two-column layout ──────────────────────────────────────────── */}
            <div className="flex flex-1 min-h-0 overflow-hidden">
                {/* Main scrollable content */}
                <div className="flex-1 min-w-0 overflow-y-auto flex flex-col">
                    {/* ── Title — Linear large title ────────────────────── */}
                    <div className="px-8 pt-6 pb-2">
                        <div className="flex items-center gap-3">
                            {isEditingName ? (
                                <input
                                    ref={nameRef}
                                    value={nameValue}
                                    autoFocus
                                    onChange={(e) =>
                                        setNameValue(e.target.value)
                                    }
                                    onBlur={() => handleSaveName(nameValue)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            nameRef.current?.blur();
                                        }
                                        if (e.key === 'Escape') {
                                            setNameValue(task.name);
                                            setIsEditingName(false);
                                        }
                                    }}
                                    className="text-xl font-bold tracking-tight text-[#1a1a2e] leading-tight bg-transparent border-none outline-none flex-1 min-w-0 p-0"
                                />
                            ) : (
                                <h1
                                    role={isLocked ? undefined : 'button'}
                                    tabIndex={isLocked ? undefined : 0}
                                    onClick={
                                        isLocked
                                            ? undefined
                                            : () => setIsEditingName(true)
                                    }
                                    onKeyDown={
                                        isLocked
                                            ? undefined
                                            : (e) => {
                                                  if (
                                                      e.key === 'Enter' ||
                                                      e.key === ' '
                                                  ) {
                                                      e.preventDefault();
                                                      setIsEditingName(true);
                                                  }
                                              }
                                    }
                                    title={
                                        isLocked ? undefined : 'Click to rename'
                                    }
                                    className={cn(
                                        'text-xl font-bold tracking-tight text-[#1a1a2e] leading-tight',
                                        !isLocked && 'cursor-text',
                                    )}
                                >
                                    {nameValue}
                                </h1>
                            )}
                            {/* Status badge inline with title */}
                            <span
                                className={cn(
                                    'inline-flex items-center gap-1.5 shrink-0 text-[12px] font-medium px-2.5 py-1 rounded-full border',
                                    effectiveApprovalStatus === 'COMPLETED' &&
                                        'text-green-600 bg-green-50 border-green-200',
                                    effectiveApprovalStatus === 'IN_REVIEW' &&
                                        'text-amber-600 bg-amber-50 border-amber-200',
                                    effectiveApprovalStatus ===
                                        'IN_PREPARATION' &&
                                        'text-[#71717a] bg-[#f4f4f5] border-[#e4e4e7]',
                                )}
                            >
                                {effectiveApprovalStatus === 'COMPLETED' && (
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                {effectiveApprovalStatus === 'IN_REVIEW' && (
                                    <Lock className="h-3.5 w-3.5" />
                                )}
                                {effectiveApprovalStatus ===
                                    'IN_PREPARATION' && (
                                    <CircleDot className="h-3.5 w-3.5" />
                                )}
                                {approvalStatusLabel(
                                    effectiveApprovalStatus,
                                    task.currentStepIndex,
                                    reviewerChain.length,
                                )}
                            </span>
                        </div>
                    </div>

                    {/* ── Description — inline editable ────────────────── */}
                    <div className="px-8 pb-3">
                        {isEditingDesc ? (
                            <textarea
                                ref={descRef}
                                value={descValue}
                                autoFocus
                                rows={4}
                                onChange={(e) => setDescValue(e.target.value)}
                                onBlur={() => handleSaveDescription(descValue)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                        setDescValue(task.description || '');
                                        setIsEditingDesc(false);
                                    }
                                }}
                                className="w-full text-[11px] leading-relaxed text-[#27272a] bg-transparent border-none outline-none resize-none p-0"
                                placeholder="Add a description…"
                            />
                        ) : (
                            <div
                                role={isLocked ? undefined : 'button'}
                                tabIndex={isLocked ? undefined : 0}
                                onClick={
                                    isLocked
                                        ? undefined
                                        : () => setIsEditingDesc(true)
                                }
                                className={cn(
                                    'text-[11px] leading-relaxed min-h-[1.5em]',
                                    descValue
                                        ? 'text-[#27272a]'
                                        : 'text-[#a1a1aa] italic',
                                    !isLocked &&
                                        'cursor-text hover:bg-[#f4f4f5]/50 rounded-md -mx-2 px-2 py-1 transition-colors',
                                )}
                            >
                                {descValue || 'Add a description…'}
                            </div>
                        )}
                    </div>

                    {/* ── Approval action strip ──────────────────────── */}
                    {(isLocked ||
                        canSubmit ||
                        canForward ||
                        canApprove ||
                        canReject ||
                        canReopen) && (
                        <TaskApprovalPanel
                            effectiveApprovalStatus={effectiveApprovalStatus}
                            isCurrentUserActiveReviewer={
                                isCurrentUserActiveReviewer
                            }
                            canSubmit={canSubmit}
                            canForward={canForward}
                            canApprove={canApprove}
                            canReject={canReject}
                            canReopen={canReopen}
                            hasUnresolvedComments={hasUnresolvedComments}
                            openCommentsCount={openCommentsCount}
                            isApprovalLoading={isApprovalLoading}
                            onSubmitTask={handleSubmitTask}
                            onRejectTask={() => dialogs.openReject()}
                            onReopenTask={handleReopenTask}
                        />
                    )}

                    <div className="border-t border-[#e4e4e7] mx-10" />

                    {/* ── Activity & Comments ──────────────────────────── */}
                    <div className="px-10 py-5 flex-1">
                        {/* Section header */}
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="font-semibold text-[14px] text-[#1a1a2e] flex items-center gap-2">
                                <span>Activity</span>
                                <span className="text-[12px] font-normal text-[#a1a1aa]">
                                    {comments.length} comment
                                    {comments.length !== 1 ? 's' : ''}
                                </span>
                            </h3>
                            {openCommentsCount > 0 && (
                                <Badge
                                    variant="outline"
                                    className="text-xs text-[#a1a1aa] border-[#e4e4e7] font-normal"
                                >
                                    {openCommentsCount} open
                                </Badge>
                            )}
                        </div>

                        {/* Thread list */}
                        {isLoadingComments ? (
                            <div className="space-y-4 mb-4">
                                {[1, 2].map((i) => (
                                    <div
                                        key={i}
                                        className="flex gap-3 animate-pulse"
                                    >
                                        <div className="h-8 w-8 bg-[var(--accent-500)]/5 rounded-full shrink-0" />
                                        <div className="flex-1 space-y-2">
                                            <div className="h-3.5 bg-[var(--accent-500)]/5 rounded w-1/4" />
                                            <div className="h-12 bg-[var(--accent-500)]/5 rounded-lg" />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : comments.length > 0 ? (
                            <div className="space-y-4 mb-4">
                                {comments.map((comment, index) => (
                                    <CommentThread
                                        key={comment.id}
                                        index={index + 1}
                                        comment={comment}
                                        onUpdate={loadComments}
                                        taskId={task.id}
                                        projectId={task.projectId}
                                        onAttach={() => dialogs.openUpload()}
                                        mentionableUsers={mentionableUsers}
                                        onDeleteRoot={(id) =>
                                            setComments((prev) =>
                                                prev.filter((c) => c.id !== id),
                                            )
                                        }
                                        onUpdateRootContent={(id, content) =>
                                            setComments((prev) =>
                                                prev.map((c) =>
                                                    c.id === id
                                                        ? {
                                                              ...c,
                                                              comment: content,
                                                          }
                                                        : c,
                                                ),
                                            )
                                        }
                                        onToggleResolved={(id, resolved) =>
                                            setComments((prev) =>
                                                prev.map((c) =>
                                                    c.id === id
                                                        ? { ...c, resolved }
                                                        : c,
                                                ),
                                            )
                                        }
                                    />
                                ))}
                            </div>
                        ) : null}

                        {/* Comment input – Linear style */}
                        <div
                            className={cn(
                                'rounded-lg border bg-white transition-all duration-150 cursor-text',
                                isCreatingThread
                                    ? 'border-[#e4e4e7] shadow-sm ring-1 ring-[var(--accent-500)]/15'
                                    : 'border-[#e4e4e7] hover:border-[var(--accent-500)]/20',
                            )}
                            onClick={() => {
                                if (!isCreatingThread)
                                    newThreadInputRef.current?.focus();
                            }}
                        >
                            <div className="px-4 py-3">
                                <RichCommentEditor
                                    ref={newThreadInputRef}
                                    onContentChange={(html, empty) => {
                                        setNewCommentContent(html);
                                        setIsNewCommentEmpty(empty);
                                    }}
                                    onFocus={() => setIsCreatingThread(true)}
                                    onBlur={(empty) => {
                                        if (
                                            empty &&
                                            !threadStateBeforeUpload.current
                                        )
                                            setIsCreatingThread(false);
                                    }}
                                    onSubmit={handleCreateComment}
                                    onCancel={() => {
                                        newThreadInputRef.current?.clear();
                                        setIsCreatingThread(false);
                                    }}
                                    placeholder="Leave a comment…"
                                    showToolbar={isCreatingThread}
                                    mentionableUsers={mentionableUsers}
                                    toolbarActions={
                                        isCreatingThread ? (
                                            <div className="ml-auto flex items-center gap-1">
                                                <button
                                                    type="button"
                                                    onMouseDown={(e) => {
                                                        e.preventDefault();
                                                        threadStateBeforeUpload.current = true;
                                                    }}
                                                    onClick={() =>
                                                        dialogs.openUpload()
                                                    }
                                                    className="h-6 w-6 inline-flex items-center justify-center rounded transition-colors text-[#a1a1aa] hover:text-[#1a1a2e] hover:bg-[#f4f4f5]"
                                                    title="Attach file"
                                                >
                                                    <Paperclip className="h-3.5 w-3.5" />
                                                </button>
                                                <Button
                                                    size="icon"
                                                    className="h-6 w-6 bg-[var(--accent-500)] text-white hover:bg-[#4a6f8a] disabled:opacity-40"
                                                    onClick={
                                                        handleCreateComment
                                                    }
                                                    disabled={
                                                        isNewCommentEmpty ||
                                                        isSubmitting
                                                    }
                                                    title="Send (⌘↵)"
                                                >
                                                    <ArrowUp className="h-3.5 w-3.5" />
                                                </Button>
                                            </div>
                                        ) : undefined
                                    }
                                />
                            </div>
                        </div>
                    </div>
                </div>

                {/* ── Right Sidebar — Linear style ─────────────────────────── */}
                <div
                    className={cn(
                        'shrink-0 border-l border-[#e4e4e7] bg-white transition-[width] duration-200 ease-linear overflow-hidden',
                        isPropertiesSidebarOpen
                            ? 'w-64 xl:w-80'
                            : 'w-0 border-l-0',
                    )}
                >
                    <div
                        className={cn(
                            'w-64 xl:w-80 overflow-y-auto h-full',
                            !isPropertiesSidebarOpen && 'invisible',
                        )}
                    >
                        {/* Properties / Custom Fields */}
                        <div className="px-5 py-4 border-b border-[#e4e4e7]">
                            <div className="flex items-center justify-between mb-3">
                                <span className="text-[13px] font-semibold text-[#27272a]">
                                    Properties
                                </span>
                                {customFields.length > 0 && (
                                    <span className="text-[12px] text-[#a1a1aa]">
                                        {customFields.length}
                                    </span>
                                )}
                            </div>

                            {customFields.length > 0 ? (
                                <div className="flex flex-col">
                                    {customFields
                                        .slice()
                                        .sort((a, b) => a.order - b.order)
                                        .map((field) => {
                                            const cfv =
                                                task.customFieldValues?.find(
                                                    (v) =>
                                                        v.customFieldId ===
                                                        field.id,
                                                );
                                            const raw = cfv?.value ?? null;

                                            let displayValue: string;
                                            if (!raw) {
                                                displayValue = '—';
                                            } else if (
                                                field.dataType === 'DATE'
                                            ) {
                                                try {
                                                    displayValue = format(
                                                        new Date(raw),
                                                        'MMM d, yyyy',
                                                    );
                                                } catch {
                                                    displayValue = raw;
                                                }
                                            } else if (
                                                field.dataType === 'USER'
                                            ) {
                                                const member =
                                                    projectMembers.find(
                                                        (m) => m.id === raw,
                                                    );
                                                displayValue = member
                                                    ? [
                                                          member.firstName,
                                                          member.lastName,
                                                      ]
                                                          .filter(Boolean)
                                                          .join(' ') ||
                                                      member.email
                                                    : raw;
                                            } else {
                                                displayValue = raw;
                                            }

                                            return (
                                                <div
                                                    key={field.id}
                                                    className="flex items-start justify-between gap-3 py-3 border-b border-[#f0f0f2] last:border-0"
                                                >
                                                    <span className="text-[13px] text-[#a1a1aa] truncate min-w-0 shrink-0 max-w-[45%]">
                                                        {field.name}
                                                    </span>
                                                    <span
                                                        className={cn(
                                                            'text-[13px] text-right max-w-[50%] break-words',
                                                            raw
                                                                ? 'text-[#27272a] font-medium'
                                                                : 'text-[#d4d4d8]',
                                                        )}
                                                    >
                                                        {displayValue}
                                                    </span>
                                                </div>
                                            );
                                        })}
                                </div>
                            ) : (
                                <p className="text-xs text-[#a1a1aa]/50 italic">
                                    No properties configured
                                </p>
                            )}
                        </div>

                        {/* Attachments */}
                        <div className="px-5 py-4 flex-1">
                            <div className="flex items-center justify-between mb-3">
                                <span className="text-[13px] font-semibold text-[#27272a]">
                                    Attachments
                                </span>
                                {isLocked && (
                                    <Lock className="h-3 w-3 text-[#a1a1aa]" />
                                )}
                                {!isLocked && (
                                    <div className="ml-auto flex items-center gap-1">
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={handleOpenLinkDoc}
                                            title="Link from library"
                                            className="h-5 w-5 text-[#a1a1aa] hover:text-[var(--accent-500)]"
                                        >
                                            <Library className="h-3 w-3" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => dialogs.openUpload()}
                                            title="Upload file"
                                            className="h-5 w-5 text-[#a1a1aa] hover:text-[var(--accent-500)]"
                                        >
                                            <Upload className="h-3 w-3" />
                                        </Button>
                                    </div>
                                )}
                            </div>
                            {linkedFiles.length > 0 ? (
                                <div className="flex flex-col gap-1.5">
                                    {linkedFiles.map((file) => (
                                        <div
                                            key={file.id}
                                            className="group flex items-center gap-2 p-2 rounded-lg border border-[#e4e4e7] hover:border-[var(--accent-500)]/30 hover:bg-[#f4f4f5] transition-all"
                                        >
                                            <button
                                                className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
                                                onClick={() =>
                                                    handleOpenFile(
                                                        file.id,
                                                        file.originalName,
                                                    )
                                                }
                                            >
                                                <div className="h-7 w-7 bg-[var(--accent-500)]/5 rounded-md flex items-center justify-center text-[var(--accent-500)] shrink-0">
                                                    <FileText className="h-3.5 w-3.5" />
                                                </div>
                                                <div className="min-w-0 text-left">
                                                    <p className="font-medium text-xs text-[#27272a] group-hover:text-[var(--accent-500)] transition-colors truncate">
                                                        {file.originalName}
                                                    </p>
                                                    <p className="text-[10px] text-[#a1a1aa]">
                                                        {(
                                                            file.filesize / 1024
                                                        ).toFixed(0)}{' '}
                                                        KB
                                                    </p>
                                                </div>
                                            </button>
                                            {!isLocked && (
                                                <button
                                                    onClick={() =>
                                                        handleRemoveFile(
                                                            file.id,
                                                        )
                                                    }
                                                    className="opacity-0 group-hover:opacity-100 shrink-0 text-[#a1a1aa] hover:text-destructive transition-all cursor-pointer"
                                                >
                                                    <XCircle className="h-3.5 w-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            ) : isLocked ? (
                                <p className="text-xs text-[#a1a1aa] text-center py-3">
                                    No attachments
                                </p>
                            ) : (
                                <button
                                    onClick={() => dialogs.openUpload()}
                                    className="w-full py-3 text-center border border-dashed border-[#e4e4e7] rounded-lg text-xs text-[#a1a1aa] hover:text-[var(--accent-500)] hover:border-[var(--accent-500)]/40 transition-colors cursor-pointer"
                                >
                                    Upload a file
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* ── Upload Dialog ─────────────────────────────────────────────── */}
            <Dialog
                open={dialogs.uploadDialogOpen}
                onOpenChange={(open) => {
                    dialogs.setUploadOpen(open);
                    if (!open) {
                        setStagedFiles([]);
                        if (threadStateBeforeUpload.current) {
                            threadStateBeforeUpload.current = false;
                            setIsCreatingThread(true);
                            requestAnimationFrame(() =>
                                newThreadInputRef.current?.focus(),
                            );
                        }
                    }
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Upload Files</DialogTitle>
                        <DialogDescription>
                            Attach files to this task.
                        </DialogDescription>
                    </DialogHeader>
                    <div
                        className={cn(
                            'flex flex-col items-center justify-center border-2 border-dashed border-[#e4e4e7] rounded-lg cursor-pointer hover:border-[var(--accent-500)]/40 hover:bg-[var(--accent-500)]/5/20 transition-colors',
                            stagedFiles.length > 0 ? 'py-4' : 'py-10',
                        )}
                        onClick={() =>
                            !isUploading && fileInputRef.current?.click()
                        }
                        onDragOver={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                        }}
                        onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!isUploading) {
                                const files = Array.from(e.dataTransfer.files);
                                if (files.length > 0) addStagedFiles(files);
                            }
                        }}
                    >
                        <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            className="hidden"
                            onChange={(e) => {
                                const files = Array.from(e.target.files ?? []);
                                if (files.length > 0) addStagedFiles(files);
                                e.target.value = '';
                            }}
                        />
                        <Upload className="h-6 w-6 text-[#a1a1aa] mb-2" />
                        <p className="text-sm font-medium text-[#27272a]">
                            Click or drag files here
                        </p>
                        <p className="text-xs text-[#a1a1aa] mt-1">
                            Any file type supported
                        </p>
                    </div>

                    {/* Staged file list */}
                    {stagedFiles.length > 0 && (
                        <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto">
                            {stagedFiles.map((file, idx) => (
                                <div
                                    key={`${file.name}-${idx}`}
                                    className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#e4e4e7] bg-muted/20"
                                >
                                    <FileText className="h-3.5 w-3.5 text-[#a1a1aa] shrink-0" />
                                    <span className="text-xs text-[#27272a] truncate flex-1">
                                        {file.name}
                                    </span>
                                    <span className="text-[10px] text-[#a1a1aa] shrink-0">
                                        {(file.size / 1024).toFixed(0)} KB
                                    </span>
                                    {!isUploading && (
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                removeStagedFile(idx);
                                            }}
                                            className="shrink-0 text-[#a1a1aa] hover:text-destructive transition-colors cursor-pointer"
                                        >
                                            <X className="h-3.5 w-3.5" />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}

                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => dialogs.closeUpload()}
                            disabled={isUploading}
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={handleUploadStagedFiles}
                            disabled={stagedFiles.length === 0 || isUploading}
                        >
                            {isUploading ? (
                                <>
                                    <div className="h-3.5 w-3.5 rounded-full border-2 border-white border-t-transparent animate-spin mr-2" />
                                    Uploading…
                                </>
                            ) : (
                                `Upload ${stagedFiles.length > 0 ? `${stagedFiles.length} file${stagedFiles.length > 1 ? 's' : ''}` : ''}`
                            )}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ── Link from Library Dialog ──────────────────────────────── */}
            <Dialog
                open={dialogs.linkDocOpen}
                onOpenChange={dialogs.setLinkDocOpen}
            >
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Link from Library</DialogTitle>
                        <DialogDescription>
                            Select documents from your organization to attach to
                            this task.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="relative">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#a1a1aa] pointer-events-none" />
                        <Input
                            placeholder="Search documents…"
                            value={docSearch}
                            onChange={(e) => setDocSearch(e.target.value)}
                            className="pl-8 h-8 text-sm"
                        />
                    </div>
                    <div className="max-h-72 overflow-y-auto space-y-1">
                        {isLoadingOrgDocs ? (
                            <div className="py-8 flex items-center justify-center">
                                <div className="h-5 w-5 rounded-full border-2 border-[var(--accent-500)] border-t-transparent animate-spin" />
                            </div>
                        ) : (
                            (() => {
                                const filtered = orgDocuments.filter((d) =>
                                    d.originalName
                                        .toLowerCase()
                                        .includes(docSearch.toLowerCase()),
                                );
                                if (filtered.length === 0) {
                                    return (
                                        <p className="py-8 text-center text-sm text-[#a1a1aa]">
                                            No documents found.
                                        </p>
                                    );
                                }
                                return filtered.map((doc) => {
                                    const already = linkedFiles.some(
                                        (f) => f.id === doc.id,
                                    );
                                    return (
                                        <button
                                            key={doc.id}
                                            onClick={() =>
                                                handleLinkDocument(doc)
                                            }
                                            disabled={already}
                                            className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg hover:bg-[var(--accent-500)]/5/40 disabled:opacity-50 disabled:cursor-default transition-colors text-left"
                                        >
                                            <div className="h-7 w-7 bg-[var(--accent-500)]/5 rounded-md flex items-center justify-center text-[var(--accent-500)] shrink-0">
                                                <FileText className="h-3.5 w-3.5" />
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <p className="text-xs font-medium text-[#27272a] truncate">
                                                    {doc.originalName}
                                                </p>
                                                <p className="text-[10px] text-[#a1a1aa]">
                                                    {(
                                                        doc.filesize / 1024
                                                    ).toFixed(0)}{' '}
                                                    KB
                                                </p>
                                            </div>
                                            {already && (
                                                <Check className="h-3.5 w-3.5 text-[var(--accent-500)] shrink-0" />
                                            )}
                                        </button>
                                    );
                                });
                            })()
                        )}
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => dialogs.closeLinkDoc()}
                        >
                            Done
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <EditTaskDialog
                open={dialogs.editDialogOpen}
                onOpenChange={dialogs.setEditOpen}
                task={task}
                onSuccess={onUpdate || (() => {})}
            />

            <Dialog
                open={dialogs.deleteDialogOpen}
                onOpenChange={dialogs.setDeleteOpen}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Delete Task</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to delete this task? This
                            action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => dialogs.closeDelete()}
                            disabled={isSubmitting}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleDeleteTask}
                            disabled={isSubmitting}
                        >
                            {isSubmitting ? 'Deleting...' : 'Delete Task'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ── Activity Log Dialog ────────────────────────────────────── */}
            <Dialog
                open={dialogs.activityLogOpen}
                onOpenChange={dialogs.setActivityLogOpen}
            >
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Activity className="h-4 w-4 text-[#a1a1aa]" />
                            Activity Log
                        </DialogTitle>
                        <DialogDescription>
                            Recent activity for <strong>{task.name}</strong>.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="max-h-[270px] overflow-y-auto -mx-1 py-2">
                        {activityItems.length > 0 ? (
                            <div className="relative">
                                <div className="absolute left-[13px] top-2 bottom-2 w-px bg-[#ebebeb]" />
                                <div className="flex flex-col gap-0">
                                    {activityItems.map((item) => (
                                        <div
                                            key={item.id}
                                            className="flex items-start gap-3 px-2 py-2.5 rounded-md hover:bg-white transition-colors"
                                        >
                                            <div
                                                className={cn(
                                                    'relative z-10 mt-0.5 flex h-3 w-3 shrink-0 items-center justify-center rounded-full ring-2 ring-white',
                                                    item.type === 'created' &&
                                                        'bg-[var(--accent-500)]',
                                                    item.type === 'assigned' &&
                                                        'bg-[#8c969e]',
                                                    item.type === 'field' &&
                                                        'bg-[#ebebeb] border border-[#e4e4e7] bg-white',
                                                )}
                                            >
                                                {item.type === 'created' && (
                                                    <CircleDot className="h-2 w-2 text-white" />
                                                )}
                                                {item.type === 'assigned' && (
                                                    <UserCheck className="h-2 w-2 text-white" />
                                                )}
                                                {item.type === 'field' && (
                                                    <SlidersHorizontal className="h-1.5 w-1.5 text-[#a1a1aa]" />
                                                )}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm text-[#27272a]">
                                                    {item.text}
                                                </p>
                                                <p className="text-xs text-[#a1a1aa] mt-0.5">
                                                    {formatRelativeTime(
                                                        new Date(
                                                            item.timestamp,
                                                        ),
                                                    )}
                                                </p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ) : (
                            <div className="py-10 text-center">
                                <Activity className="h-8 w-8 mx-auto text-[#a1a1aa]/30 mb-2" />
                                <p className="text-sm text-[#a1a1aa]">
                                    No activity yet
                                </p>
                            </div>
                        )}
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => dialogs.closeActivityLog()}
                        >
                            Close
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ── Reject / Return Dialog ─────────────────────────────────── */}
            <Dialog
                open={dialogs.rejectDialogOpen}
                onOpenChange={dialogs.setRejectOpen}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Return for Revision</DialogTitle>
                        <DialogDescription>
                            The task will be returned to the preparer. Add an
                            optional note explaining what needs to be corrected
                            — it will be posted as a comment.
                        </DialogDescription>
                    </DialogHeader>
                    <textarea
                        value={dialogs.rejectNote}
                        onChange={(e) => dialogs.setRejectNote(e.target.value)}
                        placeholder="Rejection note (optional)…"
                        rows={4}
                        className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => dialogs.closeReject()}
                            disabled={isApprovalLoading}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={() =>
                                handleRejectTask(
                                    dialogs.rejectNote || undefined,
                                )
                            }
                            disabled={isApprovalLoading}
                        >
                            Return for Revision
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ── Agent Workflows Sheet ────────────────────────────────── */}
            <Sheet
                open={dialogs.agentPanelOpen}
                onOpenChange={dialogs.setAgentPanelOpen}
            >
                <SheetContent className="sm:max-w-lg overflow-y-auto">
                    <SheetHeader>
                        <SheetTitle>Agent Workflows</SheetTitle>
                    </SheetHeader>
                    <div className="pt-4">
                        <AgentTaskPanel
                            taskId={task.id}
                            taskName={task.name}
                            projectId={task.projectId}
                        />
                    </div>
                </SheetContent>
            </Sheet>
        </div>
    );
}
