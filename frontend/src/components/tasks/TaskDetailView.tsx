'use client';

import {
    useState,
    useEffect,
    useCallback,
    useRef,
    useMemo,
    forwardRef,
    useImperativeHandle,
    type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import DOMPurify from 'isomorphic-dompurify';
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
    SmilePlus,
    SlidersHorizontal,
    ArrowUp,
    CheckCircle2,
    MoreHorizontal,
    RotateCcw,
    CircleDot,
    Lock,
    Send,
    RefreshCw,
    Bold,
    Italic,
    Underline,
    Strikethrough,
    ChevronDown,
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
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { EditTaskDialog } from '@/components/dialogs/EditTaskDialog';
import { AgentTaskPanel } from '@/components/tasks/AgentTaskPanel';
import { cn } from '@/lib/utils';
import {
    type Task,
    type Comment,
    type User,
    type CustomField,
    type Document,
    type TaskCommentReaction,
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

// ─── Helper: compact relative timestamps ──────────────────────────────────────
function formatRelativeTime(date: Date): string {
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSecs = Math.floor(diffMs / 1000);
    const diffMins = Math.floor(diffSecs / 60);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays > 30) return format(date, 'MMM d');
    if (diffDays > 0) return `${diffDays}d ago`;
    if (diffHours > 0) return `${diffHours}h ago`;
    if (diffMins > 0) return `${diffMins}m ago`;
    return 'just now';
}

// ─── Helpers ───────────────────────────────────────────────────────────────────
function ordinal(n: number): string {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return s[(v - 20) % 10] ?? s[v] ?? s[0];
}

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

// ─── Comment formatting helpers ────────────────────────────────────────────────
function sanitizeCommentHtml(html: string): string {
    return DOMPurify.sanitize(html, {
        ALLOWED_TAGS: [
            'p',
            'br',
            'b',
            'i',
            'u',
            'strong',
            'em',
            'a',
            'ul',
            'ol',
            'li',
            'span',
            'div',
            'img',
            'h1',
            'h2',
            'h3',
            'blockquote',
            'code',
            'pre',
        ],
        ALLOWED_ATTR: [
            'href',
            'src',
            'alt',
            'class',
            'style',
            'target',
            'rel',
            'data-mention-id',
        ],
        ALLOW_DATA_ATTR: false,
    });
}

interface RichEditorHandle {
    clear: () => void;
    focus: () => void;
}

const RichCommentEditor = forwardRef<
    RichEditorHandle,
    {
        onContentChange: (html: string, isEmpty: boolean) => void;
        onSubmit?: () => void;
        onCancel?: () => void;
        onFocus?: () => void;
        onBlur?: (isEmpty: boolean) => void;
        placeholder?: string;
        showToolbar?: boolean;
        toolbarActions?: ReactNode;
        mentionableUsers?: User[];
        initialContent?: string;
    }
>(function RichCommentEditor(
    {
        onContentChange,
        onSubmit,
        onCancel,
        onFocus,
        onBlur,
        placeholder,
        showToolbar,
        toolbarActions,
        mentionableUsers = [],
        initialContent,
    },
    ref,
) {
    const divRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (initialContent && divRef.current) {
            divRef.current.innerHTML = sanitizeCommentHtml(initialContent);
            const empty =
                !divRef.current.textContent?.trim() &&
                !divRef.current.querySelector('img');
            onContentChange(initialContent, empty);
            // Move cursor to end
            const range = document.createRange();
            range.selectNodeContents(divRef.current);
            range.collapse(false);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
        }
    }, []);
    const [isEmpty, setIsEmpty] = useState(true);
    const [activeFormats, setActiveFormats] = useState<Set<string>>(new Set());

    // ── Mention state ──────────────────────────────────────────────────────────
    const [mentionOpen, setMentionOpen] = useState(false);
    const [mentionQuery, setMentionQuery] = useState('');
    const [mentionIndex, setMentionIndex] = useState(0);
    const [mentionPos, setMentionPos] = useState({ top: 0, left: 0 });

    const filteredMentions = useMemo(() => {
        if (!mentionableUsers.length) return [];
        const q = mentionQuery.toLowerCase();
        return mentionableUsers
            .filter((u) => {
                const name = `${u.firstName ?? ''} ${u.lastName ?? ''}`
                    .toLowerCase()
                    .trim();
                return (
                    !q || name.includes(q) || u.email.toLowerCase().includes(q)
                );
            })
            .slice(0, 6);
    }, [mentionableUsers, mentionQuery]);

    useImperativeHandle(ref, () => ({
        clear: () => {
            if (divRef.current) {
                divRef.current.innerHTML = '';
                setIsEmpty(true);
                setMentionOpen(false);
                onContentChange('', true);
            }
        },
        focus: () => divRef.current?.focus(),
    }));

    const syncFormats = useCallback(() => {
        const fmts = new Set<string>();
        if (document.queryCommandState('bold')) fmts.add('bold');
        if (document.queryCommandState('italic')) fmts.add('italic');
        if (document.queryCommandState('underline')) fmts.add('underline');
        if (document.queryCommandState('strikeThrough'))
            fmts.add('strikeThrough');
        setActiveFormats(fmts);
    }, []);

    const isEditorEmpty = useCallback((el: HTMLDivElement) => {
        return !el.textContent?.trim() && !el.querySelector('img');
    }, []);

    const execFormat = useCallback(
        (cmd: string, val?: string) => {
            divRef.current?.focus();
            document.execCommand(cmd, false, val);
            syncFormats();
            const html = divRef.current?.innerHTML ?? '';
            const empty = divRef.current ? isEditorEmpty(divRef.current) : true;
            onContentChange(html, empty);
        },
        [syncFormats, onContentChange, isEditorEmpty],
    );

    // Check if cursor is right after an @query pattern and open/close mention dropdown
    const checkForMention = useCallback(() => {
        if (!mentionableUsers.length) return;
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || !divRef.current) {
            setMentionOpen(false);
            return;
        }
        const range = sel.getRangeAt(0);
        const preRange = document.createRange();
        preRange.selectNodeContents(divRef.current);
        preRange.setEnd(range.endContainer, range.endOffset);
        const textBefore = preRange.toString();

        // Match a bare @ or @ followed by word chars (no spaces) at the very end
        const match = textBefore.match(/@([\w.]*)$/);
        if (!match) {
            setMentionOpen(false);
            return;
        }

        setMentionQuery(match[1]);
        setMentionIndex(0);
        setMentionOpen(true);

        // Position the dropdown just below the cursor
        const rect = range.getBoundingClientRect();
        setMentionPos({ top: rect.bottom + 6, left: rect.left });
    }, [mentionableUsers.length]);

    // Insert a mention chip and close the dropdown
    const insertMention = useCallback(
        (user: User) => {
            const el = divRef.current;
            const sel = window.getSelection();
            if (!el || !sel || sel.rangeCount === 0) return;

            const range = sel.getRangeAt(0);
            const node = range.startContainer;
            if (node.nodeType !== Node.TEXT_NODE) return;

            const text = node.textContent ?? '';
            const cursorPos = range.startOffset;
            const textBefore = text.slice(0, cursorPos);
            const atIdx = textBefore.lastIndexOf('@');
            if (atIdx === -1) return;

            // Select from @ to cursor so we can replace it
            const replaceRange = document.createRange();
            replaceRange.setStart(node, atIdx);
            replaceRange.setEnd(node, cursorPos);
            sel.removeAllRanges();
            sel.addRange(replaceRange);

            const displayName = user.firstName
                ? `${user.firstName} ${user.lastName ?? ''}`.trim()
                : user.email;

            document.execCommand(
                'insertHTML',
                false,
                `<span class="mention" data-user-id="${user.id}" contenteditable="false">@${displayName}</span>&nbsp;`,
            );

            setMentionOpen(false);
            setMentionQuery('');

            const html = el.innerHTML;
            const empty = isEditorEmpty(el);
            setIsEmpty(empty);
            onContentChange(html, empty);
        },
        [isEditorEmpty, onContentChange],
    );

    const handleInput = useCallback(() => {
        const el = divRef.current;
        if (!el) return;
        const html = el.innerHTML;
        const empty = isEditorEmpty(el);
        setIsEmpty(empty);
        syncFormats();
        onContentChange(html, empty);
        checkForMention();
    }, [syncFormats, onContentChange, isEditorEmpty, checkForMention]);

    const handlePaste = useCallback(
        (e: React.ClipboardEvent) => {
            e.preventDefault();

            // Check for image in clipboard first
            const items = Array.from(e.clipboardData.items);
            const imageItem = items.find((item) =>
                item.type.startsWith('image/'),
            );

            if (imageItem) {
                const file = imageItem.getAsFile();
                if (file) {
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                        const dataUrl = ev.target?.result as string;
                        const img = document.createElement('img');
                        img.src = dataUrl;
                        img.style.maxWidth = '100%';
                        img.style.borderRadius = '6px';
                        img.style.marginTop = '4px';
                        img.style.display = 'block';
                        divRef.current?.focus();
                        const sel = window.getSelection();
                        if (sel && sel.rangeCount > 0) {
                            const range = sel.getRangeAt(0);
                            range.deleteContents();
                            range.insertNode(img);
                            range.setStartAfter(img);
                            range.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(range);
                        } else {
                            divRef.current?.appendChild(img);
                        }
                        handleInput();
                    };
                    reader.readAsDataURL(file);
                    return;
                }
            }

            // Fall back to plain text
            const text = e.clipboardData.getData('text/plain');
            document.execCommand('insertText', false, text);
            handleInput();
        },
        [handleInput],
    );

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            // Mention dropdown navigation takes priority
            if (mentionOpen && filteredMentions.length > 0) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionIndex((i) =>
                        Math.min(i + 1, filteredMentions.length - 1),
                    );
                    return;
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionIndex((i) => Math.max(i - 1, 0));
                    return;
                }
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const selected = filteredMentions[mentionIndex];
                    if (selected) insertMention(selected);
                    return;
                }
                if (e.key === 'Escape') {
                    e.preventDefault();
                    setMentionOpen(false);
                    return;
                }
            }

            const mod = e.metaKey || e.ctrlKey;
            if (mod && e.key === 'Enter') {
                e.preventDefault();
                onSubmit?.();
                return;
            }
            if (e.key === 'Escape') {
                onCancel?.();
                return;
            }
            if (mod && e.key === 'b') {
                e.preventDefault();
                execFormat('bold');
            }
            if (mod && e.key === 'i') {
                e.preventDefault();
                execFormat('italic');
            }
            if (mod && e.key === 'u') {
                e.preventDefault();
                execFormat('underline');
            }
        },
        [
            execFormat,
            onSubmit,
            onCancel,
            mentionOpen,
            filteredMentions,
            mentionIndex,
            insertMention,
        ],
    );

    const fmtBtnCls = (active: boolean) =>
        cn(
            'h-6 w-6 inline-flex items-center justify-center rounded transition-colors',
            active
                ? 'bg-[var(--accent-500)]/5 text-[var(--accent-500)]'
                : 'text-[#a1a1aa] hover:text-[#1a1a2e] hover:bg-[#f4f4f5]',
        );

    return (
        <div className="flex-1 min-w-0">
            {/* Editable area */}
            <div className="relative">
                {isEmpty && placeholder && (
                    <span className="absolute inset-0 text-sm text-[#a1a1aa] pointer-events-none select-none">
                        {placeholder}
                    </span>
                )}
                <div
                    ref={divRef}
                    contentEditable
                    suppressContentEditableWarning
                    onInput={handleInput}
                    onPaste={handlePaste}
                    onKeyDown={handleKeyDown}
                    onKeyUp={syncFormats}
                    onMouseUp={syncFormats}
                    onFocus={onFocus}
                    onBlur={() => {
                        // Delay closing so clicks on the mention list are registered first
                        setTimeout(() => setMentionOpen(false), 150);
                        onBlur?.(isEmpty);
                    }}
                    className="text-sm outline-none text-[#27272a] leading-relaxed min-h-5 [&_.mention]:text-[var(--accent-500)] [&_.mention]:font-medium [&_.mention]:bg-[var(--accent-500)]/5 [&_.mention]:px-1 [&_.mention]:rounded [&_.mention]:text-xs"
                />
            </div>

            {/* Mention dropdown — rendered in a portal so it escapes overflow:hidden containers */}
            {mentionOpen &&
                filteredMentions.length > 0 &&
                typeof document !== 'undefined' &&
                createPortal(
                    <div
                        style={{
                            position: 'fixed',
                            top: mentionPos.top,
                            left: mentionPos.left,
                            zIndex: 9999,
                        }}
                        className="w-56 rounded-lg border border-[#e4e4e7] bg-white shadow-lg overflow-hidden"
                        onMouseDown={(e) => e.preventDefault()}
                    >
                        <div className="px-2 py-1 border-b border-[#e4e4e7]/50">
                            <p className="text-[10px] font-medium text-[#a1a1aa] uppercase tracking-wide">
                                Mention someone
                            </p>
                        </div>
                        {filteredMentions.map((user, idx) => {
                            const initials = user.firstName
                                ? `${user.firstName[0]}${user.lastName?.[0] ?? ''}`.toUpperCase()
                                : user.email[0].toUpperCase();
                            const name = user.firstName
                                ? `${user.firstName} ${user.lastName ?? ''}`.trim()
                                : user.email;
                            return (
                                <button
                                    key={user.id}
                                    type="button"
                                    onMouseDown={(e) => {
                                        e.preventDefault();
                                        insertMention(user);
                                    }}
                                    className={cn(
                                        'w-full flex items-center gap-2 px-2 py-1.5 text-left transition-colors cursor-pointer',
                                        idx === mentionIndex
                                            ? 'bg-[var(--accent-500)]/5'
                                            : 'hover:bg-white',
                                    )}
                                >
                                    <div className="h-6 w-6 rounded-full bg-[var(--accent-500)]/5 border border-[#e4e4e7] flex items-center justify-center text-[10px] font-semibold text-[var(--accent-500)] shrink-0">
                                        {initials}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <p className="text-xs font-medium text-[#1a1a2e] truncate">
                                            {name}
                                        </p>
                                        <p className="text-[10px] text-[#a1a1aa] truncate">
                                            {user.email}
                                        </p>
                                    </div>
                                </button>
                            );
                        })}
                    </div>,
                    document.body,
                )}

            {/* Formatting toolbar */}
            {showToolbar && (
                <div className="flex items-center gap-0.5 mt-2 pt-1.5 border-t border-[#e4e4e7]/50">
                    <button
                        type="button"
                        onMouseDown={(e) => {
                            e.preventDefault();
                            execFormat('bold');
                        }}
                        title="Bold (⌘B)"
                        className={fmtBtnCls(activeFormats.has('bold'))}
                    >
                        <Bold className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onMouseDown={(e) => {
                            e.preventDefault();
                            execFormat('italic');
                        }}
                        title="Italic (⌘I)"
                        className={fmtBtnCls(activeFormats.has('italic'))}
                    >
                        <Italic className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onMouseDown={(e) => {
                            e.preventDefault();
                            execFormat('underline');
                        }}
                        title="Underline (⌘U)"
                        className={fmtBtnCls(activeFormats.has('underline'))}
                    >
                        <Underline className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onMouseDown={(e) => {
                            e.preventDefault();
                            execFormat('strikeThrough');
                        }}
                        title="Strikethrough"
                        className={fmtBtnCls(
                            activeFormats.has('strikeThrough'),
                        )}
                    >
                        <Strikethrough className="h-3.5 w-3.5" />
                    </button>
                    {toolbarActions}
                </div>
            )}
        </div>
    );
});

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
                        <div className="px-8 pb-3">
                            {/* Locked banner for preparer / non-reviewer when task is IN_REVIEW */}
                            {effectiveApprovalStatus === 'IN_REVIEW' &&
                                !isCurrentUserActiveReviewer && (
                                    <div className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                                        <Lock className="h-4 w-4 text-amber-600 shrink-0" />
                                        <div className="flex-1">
                                            <span className="text-[13px] font-medium text-amber-700">
                                                Locked — Under Review
                                            </span>
                                            <p className="text-[12px] text-amber-600 mt-0.5">
                                                This task has been submitted and
                                                is awaiting reviewer approval.
                                            </p>
                                        </div>
                                    </div>
                                )}

                            {/* Locked banner for completed task */}
                            {effectiveApprovalStatus === 'COMPLETED' &&
                                !canReopen && (
                                    <div className="flex items-center gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
                                        <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                                        <div className="flex-1">
                                            <span className="text-[13px] font-medium text-green-700">
                                                Complete
                                            </span>
                                            <p className="text-[12px] text-green-600 mt-0.5">
                                                This task has been approved and
                                                completed.
                                            </p>
                                        </div>
                                    </div>
                                )}

                            {/* Submit button for preparer */}
                            {canSubmit && (
                                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-4 py-3">
                                    <Send className="h-4 w-4 text-[var(--accent-500)] shrink-0" />
                                    <span className="text-[13px] text-[#52525b] flex-1 whitespace-nowrap">
                                        Ready to submit this task for review?
                                    </span>
                                    <Button
                                        size="sm"
                                        className="cursor-pointer bg-[var(--accent-500)] hover:bg-[#4a6f8a] text-white h-8 text-[12px]"
                                        onClick={handleSubmitTask}
                                        disabled={isApprovalLoading}
                                    >
                                        <Send className="h-3 w-3 mr-1.5" />
                                        Submit for Review
                                    </Button>
                                </div>
                            )}

                            {/* Reviewer action bar */}
                            {(canForward || canApprove || canReject) && (
                                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                                    <UserCheck className="h-4 w-4 text-amber-600 shrink-0" />
                                    <span className="text-[13px] text-amber-700 font-medium flex-1 whitespace-nowrap">
                                        This task is awaiting your review
                                    </span>
                                    <div className="flex items-center gap-2">
                                        {canReject && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="cursor-pointer border-red-200 text-red-600 hover:bg-red-50 h-8 text-[12px]"
                                                onClick={() =>
                                                    dialogs.openReject()
                                                }
                                                disabled={isApprovalLoading}
                                            >
                                                <XCircle className="h-3 w-3 mr-1.5" />
                                                Reject
                                            </Button>
                                        )}
                                        {canForward && (
                                            <Button
                                                size="sm"
                                                className="cursor-pointer bg-[var(--accent-500)] hover:bg-[#4a6f8a] text-white h-8 text-[12px]"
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
                                                className="cursor-pointer bg-green-600 hover:bg-green-700 text-white h-8 text-[12px] disabled:opacity-50"
                                                onClick={handleSubmitTask}
                                                disabled={
                                                    isApprovalLoading ||
                                                    hasUnresolvedComments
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
                                    </div>
                                </div>
                            )}

                            {/* Reopen action for completed task */}
                            {canReopen && (
                                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
                                    <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                                    <span className="text-[13px] text-green-700 font-medium flex-1 whitespace-nowrap">
                                        This task has been approved and
                                        completed.
                                    </span>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="cursor-pointer h-8 text-[12px]"
                                        onClick={handleReopenTask}
                                        disabled={isApprovalLoading}
                                    >
                                        <RefreshCw className="h-3 w-3 mr-1.5" />
                                        Reopen
                                    </Button>
                                </div>
                            )}

                            {/* Unresolved comments warning */}
                            {hasUnresolvedComments && (
                                <div className="flex items-center gap-2 mt-2 text-[12px] text-amber-600">
                                    <XCircle className="h-3.5 w-3.5" />
                                    <span>
                                        {openCommentsCount} unresolved comment
                                        thread{openCommentsCount > 1 ? 's' : ''}{' '}
                                        must be resolved before approval
                                    </span>
                                </div>
                            )}
                        </div>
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

// ─── CommentBubble ─────────────────────────────────────────────────────────────
// Renders a single comment (reply) inside a CommentThread card row.
// Uses named-group (group/bubble) to scope hover actions.
function CommentBubble({
    comment,
    isResolutionTarget = false,
    onUpdate,
    taskId,
    projectId,
    onResolve,
    mentionableUsers = [],
    onDeleteReply,
    onUpdateReplyContent,
}: {
    comment: Comment;
    isResolutionTarget?: boolean;
    onUpdate: () => void;
    taskId: string;
    projectId: string;
    onResolve?: () => void;
    mentionableUsers?: User[];
    onDeleteReply?: (replyId: string) => void;
    onUpdateReplyContent?: (replyId: string, content: string) => void;
}) {
    const { getToken, userId } = useAuth();
    const [isEditing, setIsEditing] = useState(false);
    const [editContent, setEditContent] = useState('');
    const [isEditEmpty, setIsEditEmpty] = useState(false);
    const editRef = useRef<RichEditorHandle>(null);
    const [localReactions, setLocalReactions] = useState<TaskCommentReaction[]>(
        comment.reactions ?? [],
    );

    useEffect(() => {
        setLocalReactions(comment.reactions ?? []);
    }, [comment.reactions]);

    const handleSaveEdit = async () => {
        if (isEditEmpty) return;
        onUpdateReplyContent?.(comment.id, editContent);
        setIsEditing(false);
        try {
            const token = await getToken();
            if (!token) {
                onUpdate();
                return;
            }
            await taskCommentApi.updateComment(
                token,
                projectId,
                taskId,
                comment.id,
                editContent,
            );
            onUpdate();
        } catch {
            onUpdate();
            toast.error('Failed to update comment');
        }
    };

    const handleDelete = async () => {
        onDeleteReply?.(comment.id);
        try {
            const token = await getToken();
            if (!token) {
                onUpdate();
                return;
            }
            await taskCommentApi.deleteComment(
                token,
                projectId,
                taskId,
                comment.id,
            );
            onUpdate();
        } catch {
            onUpdate();
            toast.error('Failed to delete comment');
        }
    };

    const reactionGroups = localReactions.reduce(
        (acc, reaction) => {
            if (!acc[reaction.emoji]) acc[reaction.emoji] = [];
            acc[reaction.emoji]!.push(reaction);
            return acc;
        },
        {} as Record<string, TaskCommentReaction[]>,
    );

    const handleReaction = async (emoji: string) => {
        const alreadyReacted = localReactions.some(
            (r) => r.emoji === emoji && r.userId === userId,
        );
        const prev = localReactions;
        if (alreadyReacted) {
            setLocalReactions((rs) =>
                rs.filter((r) => !(r.emoji === emoji && r.userId === userId)),
            );
        } else {
            const optimistic: TaskCommentReaction = {
                id: `optimistic-${Date.now()}`,
                emoji,
                userId: userId ?? '',
                user: { id: userId ?? '', email: '' },
                commentId: comment.id,
                createdAt: new Date().toISOString(),
            };
            setLocalReactions((rs) => [...rs, optimistic]);
        }
        try {
            const token = await getToken();
            if (!token) return;
            await taskCommentApi.toggleReaction(
                token,
                projectId,
                taskId,
                comment.id,
                emoji,
            );
            onUpdate();
        } catch {
            setLocalReactions(prev);
            toast.error('Failed to update reaction');
        }
    };

    const commentContent = comment.comment || '';
    const relativeTime = formatRelativeTime(new Date(comment.createdAt));

    return (
        <div className="group/bubble relative flex items-start gap-3 min-w-0">
            <Avatar className="h-7 w-7 border border-[#e4e4e7] shrink-0 mt-0.5">
                <AvatarFallback className="bg-[var(--accent-500)]/5 text-[var(--accent-500)] text-xs font-medium">
                    {comment.user.firstName?.[0]}
                    {comment.user.lastName?.[0]}
                </AvatarFallback>
            </Avatar>

            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 mb-1 flex-wrap">
                    <span className="font-medium text-sm text-[#1a1a2e]">
                        {comment.user.firstName} {comment.user.lastName}
                    </span>
                    <span className="text-xs text-muted-foreground">
                        {relativeTime}
                    </span>
                    {isResolutionTarget && (
                        <Badge
                            className="h-4 px-1.5 text-[10px] font-medium rounded-sm bg-green-50 text-green-700 border-green-200"
                            variant="outline"
                        >
                            Resolved this
                        </Badge>
                    )}
                </div>

                {isEditing ? (
                    <RichCommentEditor
                        ref={editRef}
                        initialContent={comment.comment || ''}
                        onContentChange={(html, empty) => {
                            setEditContent(html);
                            setIsEditEmpty(empty);
                        }}
                        onSubmit={handleSaveEdit}
                        onCancel={() => setIsEditing(false)}
                        showToolbar
                        mentionableUsers={mentionableUsers}
                    />
                ) : (
                    <div
                        className="text-sm text-[#27272a] leading-relaxed wrap-break-word [&_b]:font-bold [&_strong]:font-bold [&_u]:underline [&_s]:line-through [&_strike]:line-through [&_img]:max-w-full [&_img]:rounded-md [&_img]:mt-1 [&_img]:block [&_img]:cursor-zoom-in [&_.mention]:text-[var(--accent-500)] [&_.mention]:font-medium [&_.mention]:bg-[var(--accent-500)]/5 [&_.mention]:px-1 [&_.mention]:rounded [&_.mention]:text-xs"
                        dangerouslySetInnerHTML={{
                            __html: sanitizeCommentHtml(commentContent),
                        }}
                    />
                )}

                {Object.keys(reactionGroups).length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                        {Object.entries(reactionGroups).map(
                            ([emoji, reactions]) => {
                                const hasReacted = reactions?.some(
                                    (r) => r.userId === userId,
                                );
                                return (
                                    <button
                                        key={emoji}
                                        onClick={() => handleReaction(emoji)}
                                        className={cn(
                                            'inline-flex items-center gap-0.5 h-5 px-1.5 rounded-full text-[11px] border transition-colors cursor-pointer',
                                            hasReacted
                                                ? 'bg-[var(--accent-500)]/5 border-[var(--accent-500)]/30 text-[var(--accent-500)]'
                                                : 'bg-transparent border-[#e4e4e7] text-[#a1a1aa] hover:bg-[#f4f4f5]',
                                        )}
                                    >
                                        <span>{emoji}</span>
                                        <span className="font-medium">
                                            {reactions?.length}
                                        </span>
                                    </button>
                                );
                            },
                        )}
                    </div>
                )}
            </div>

            {/* Hover action pill */}
            <div
                className={cn(
                    'absolute right-0 top-0 z-10',
                    'flex items-center gap-0.5 px-0.5 py-0.5',
                    'bg-background border border-[#e4e4e7] rounded-md shadow-sm',
                    'opacity-0 group-hover/bubble:opacity-100 transition-opacity duration-100',
                )}
            >
                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-[#a1a1aa] hover:text-[#1a1a2e]"
                            title="Add reaction"
                        >
                            <SmilePlus className="h-3.5 w-3.5" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent
                        className="w-auto p-1"
                        side="top"
                        align="end"
                    >
                        <div className="flex gap-0.5">
                            {[
                                '👍',
                                '👎',
                                '😄',
                                '🎉',
                                '😕',
                                '❤️',
                                '🚀',
                                '👀',
                            ].map((emoji) => (
                                <button
                                    key={emoji}
                                    onClick={() => handleReaction(emoji)}
                                    className="p-1.5 hover:bg-[#f4f4f5] rounded text-base leading-none transition-colors cursor-pointer"
                                >
                                    {emoji}
                                </button>
                            ))}
                        </div>
                    </PopoverContent>
                </Popover>

                {onResolve && (
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-[#a1a1aa] hover:text-green-600"
                        onClick={onResolve}
                        title="Resolve thread"
                    >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                    </Button>
                )}

                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-[#a1a1aa] hover:text-[#1a1a2e]"
                        >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-36">
                        <DropdownMenuItem onClick={() => setIsEditing(true)}>
                            <Edit2 className="h-3.5 w-3.5 mr-2" />
                            Edit
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onClick={handleDelete}
                        >
                            <Trash2 className="h-3.5 w-3.5 mr-2" />
                            Delete
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </div>
    );
}

// ─── CommentThread ─────────────────────────────────────────────────────────────
// Linear-style card: root comment → replies → reply input. Collapsible.
function CommentThread({
    comment,
    index,
    onUpdate,
    taskId,
    projectId,
    onAttach,
    mentionableUsers = [],
    onDeleteRoot,
    onUpdateRootContent,
    onToggleResolved,
}: {
    comment: Comment;
    index: number;
    onUpdate: () => void;
    taskId: string;
    projectId: string;
    onAttach?: () => void;
    mentionableUsers?: User[];
    onDeleteRoot?: (commentId: string) => void;
    onUpdateRootContent?: (commentId: string, content: string) => void;
    onToggleResolved?: (commentId: string, resolved: boolean) => void;
}) {
    const { getToken, userId } = useAuth();
    const { user: currentUser } = useUser();
    const [isCollapsed, setIsCollapsed] = useState(false);
    const [replyContent, setReplyContent] = useState('');
    const [isReplyEmpty, setIsReplyEmpty] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isReplyFocused, setIsReplyFocused] = useState(false);
    const replyInputRef = useRef<RichEditorHandle>(null);
    const [isEditingRoot, setIsEditingRoot] = useState(false);
    const [editRootContent, setEditRootContent] = useState('');
    const [isEditRootEmpty, setIsEditRootEmpty] = useState(false);
    const editRootRef = useRef<RichEditorHandle>(null);

    const handleSaveRootEdit = async () => {
        if (isEditRootEmpty) return;
        onUpdateRootContent?.(comment.id, editRootContent);
        setIsEditingRoot(false);
        try {
            const token = await getToken();
            if (!token) {
                onUpdate();
                return;
            }
            await taskCommentApi.updateComment(
                token,
                projectId,
                taskId,
                comment.id,
                editRootContent,
            );
            onUpdate();
        } catch {
            onUpdate();
            toast.error('Failed to update comment');
        }
    };

    const handleDeleteRoot = async () => {
        onDeleteRoot?.(comment.id);
        try {
            const token = await getToken();
            if (!token) {
                onUpdate();
                return;
            }
            await taskCommentApi.deleteComment(
                token,
                projectId,
                taskId,
                comment.id,
            );
            onUpdate();
        } catch {
            onUpdate();
            toast.error('Failed to delete comment');
        }
    };
    const [localReplies, setLocalReplies] = useState<Comment[]>(
        comment.replies ?? [],
    );

    // Sync local replies when parent refreshes with real server data
    useEffect(() => {
        setLocalReplies(comment.replies ?? []);
    }, [comment.replies]);

    // Optimistic reply state
    const [deletedReplyIds, setDeletedReplyIds] = useState<Set<string>>(
        new Set(),
    );
    const [replyContentOverrides, setReplyContentOverrides] = useState<
        Record<string, string>
    >({});

    const isResolved = comment.resolved;
    const replies = localReplies.filter((r) => !deletedReplyIds.has(r.id));

    const [localRootReactions, setLocalRootReactions] = useState<
        TaskCommentReaction[]
    >(comment.reactions ?? []);

    useEffect(() => {
        setLocalRootReactions(comment.reactions ?? []);
    }, [comment.reactions]);

    const rootReactionGroups = localRootReactions.reduce(
        (acc, reaction) => {
            if (!acc[reaction.emoji]) acc[reaction.emoji] = [];
            acc[reaction.emoji]!.push(reaction);
            return acc;
        },
        {} as Record<string, TaskCommentReaction[]>,
    );

    const handleRootReaction = async (emoji: string) => {
        const alreadyReacted = localRootReactions.some(
            (r) => r.emoji === emoji && r.userId === userId,
        );
        const prev = localRootReactions;
        if (alreadyReacted) {
            setLocalRootReactions((rs) =>
                rs.filter((r) => !(r.emoji === emoji && r.userId === userId)),
            );
        } else {
            const optimistic: TaskCommentReaction = {
                id: `optimistic-${Date.now()}`,
                emoji,
                userId: userId ?? '',
                user: { id: userId ?? '', email: '' },
                commentId: comment.id,
                createdAt: new Date().toISOString(),
            };
            setLocalRootReactions((rs) => [...rs, optimistic]);
        }
        try {
            const token = await getToken();
            if (!token) return;
            await taskCommentApi.toggleReaction(
                token,
                projectId,
                taskId,
                comment.id,
                emoji,
            );
            onUpdate();
        } catch {
            setLocalRootReactions(prev);
            toast.error('Failed to update reaction');
        }
    };

    const handleResolve = async () => {
        onToggleResolved?.(comment.id, true);
        try {
            setIsSubmitting(true);
            const token = await getToken();
            if (!token) {
                onToggleResolved?.(comment.id, false);
                return;
            }
            await taskCommentApi.resolveComment(
                token,
                projectId,
                taskId,
                comment.id,
            );
            toast.success('Thread resolved');
            onUpdate();
        } catch {
            onToggleResolved?.(comment.id, false);
            toast.error('Failed to resolve thread');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleReopen = async () => {
        onToggleResolved?.(comment.id, false);
        try {
            setIsSubmitting(true);
            const token = await getToken();
            if (!token) {
                onToggleResolved?.(comment.id, true);
                return;
            }
            await taskCommentApi.reopenComment(
                token,
                projectId,
                taskId,
                comment.id,
            );
            toast.success('Thread reopened');
            onUpdate();
        } catch {
            onToggleResolved?.(comment.id, true);
            toast.error('Failed to reopen thread');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleReply = async () => {
        if (isReplyEmpty) return;

        const content = replyContent;
        const optimisticId = `optimistic-${Date.now()}`;
        const optimisticReply: Comment = {
            id: optimisticId,
            comment: content,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            user: {
                id: currentUser?.id ?? '',
                email: currentUser?.email ?? '',
                firstName: currentUser?.firstName,
                lastName: currentUser?.lastName,
            },
            resolved: false,
            replies: [],
            reactions: [],
            parentId: comment.id,
        };

        // Update UI immediately
        setLocalReplies((prev) => [...prev, optimisticReply]);
        replyInputRef.current?.clear();
        setReplyContent('');
        setIsReplyFocused(false);

        try {
            const token = await getToken();
            if (!token) {
                setLocalReplies((prev) =>
                    prev.filter((r) => r.id !== optimisticId),
                );
                toast.error('Authentication required');
                return;
            }
            await taskCommentApi.createComment(token, projectId, taskId, {
                comment: content,
                parentId: comment.id,
            });
            onUpdate();
        } catch {
            setLocalReplies((prev) =>
                prev.filter((r) => r.id !== optimisticId),
            );
            toast.error('Failed to add reply');
        }
    };

    const rootRelativeTime = formatRelativeTime(new Date(comment.createdAt));

    return (
        <div
            className={cn(
                'rounded-lg border overflow-hidden shadow-sm',
                'animate-in fade-in slide-in-from-bottom-2 duration-200',
                isResolved
                    ? 'border-[#e4e4e7]/50 bg-white/60'
                    : 'border-[#e4e4e7] bg-white',
            )}
        >
            {/* ── Root comment ─────────────────────────────────────── */}
            <div className="group/root relative px-4 pt-3 pb-3">
                <div className="flex items-start gap-3">
                    <Avatar className="h-7 w-7 border border-[#e4e4e7] shrink-0 mt-0.5">
                        <AvatarFallback className="bg-[var(--accent-500)]/5 text-[var(--accent-500)] text-xs font-medium">
                            {comment.user.firstName?.[0]}
                            {comment.user.lastName?.[0]}
                        </AvatarFallback>
                    </Avatar>

                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 mb-1">
                            <span className="text-xs font-mono text-[#a1a1aa]/60 select-none">
                                #{index}
                            </span>
                            <span className="font-medium text-sm text-[#1a1a2e]">
                                {comment.user.firstName} {comment.user.lastName}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {rootRelativeTime}
                            </span>
                            {isCollapsed && !isResolved && (
                                <span className="text-xs text-muted-foreground/60">
                                    {replies.length > 0
                                        ? `· ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`
                                        : '· no replies'}
                                </span>
                            )}
                        </div>

                        {isCollapsed && (
                            <p className="text-sm text-[#a1a1aa] truncate">
                                {(comment.comment || '')
                                    .replace(/<[^>]*>/g, '')
                                    .trim()
                                    .slice(0, 120) || ''}
                            </p>
                        )}

                        {!isCollapsed && (
                            <>
                                {isEditingRoot ? (
                                    <RichCommentEditor
                                        ref={editRootRef}
                                        initialContent={comment.comment || ''}
                                        onContentChange={(html, empty) => {
                                            setEditRootContent(html);
                                            setIsEditRootEmpty(empty);
                                        }}
                                        onSubmit={handleSaveRootEdit}
                                        onCancel={() => setIsEditingRoot(false)}
                                        showToolbar
                                        mentionableUsers={mentionableUsers}
                                    />
                                ) : (
                                    <div
                                        className="text-sm text-[#27272a] leading-relaxed wrap-break-word [&_b]:font-bold [&_strong]:font-bold [&_u]:underline [&_s]:line-through [&_strike]:line-through"
                                        dangerouslySetInnerHTML={{
                                            __html: sanitizeCommentHtml(
                                                comment.comment || '',
                                            ),
                                        }}
                                    />
                                )}
                                {Object.keys(rootReactionGroups).length > 0 && (
                                    <div className="flex flex-wrap gap-1 mt-2">
                                        {Object.entries(rootReactionGroups).map(
                                            ([emoji, reactions]) => {
                                                const hasReacted =
                                                    reactions?.some(
                                                        (r) =>
                                                            r.userId === userId,
                                                    );
                                                return (
                                                    <button
                                                        key={emoji}
                                                        onClick={() =>
                                                            handleRootReaction(
                                                                emoji,
                                                            )
                                                        }
                                                        className={cn(
                                                            'inline-flex items-center gap-0.5 h-5 px-1.5 rounded-full text-[11px] border transition-colors cursor-pointer',
                                                            hasReacted
                                                                ? 'bg-[var(--accent-500)]/5 border-[var(--accent-500)]/30 text-[var(--accent-500)]'
                                                                : 'bg-transparent border-[#e4e4e7] text-[#a1a1aa] hover:bg-[#f4f4f5]',
                                                        )}
                                                    >
                                                        <span>{emoji}</span>
                                                        <span className="font-medium">
                                                            {reactions?.length}
                                                        </span>
                                                    </button>
                                                );
                                            },
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </div>

                    {/* Collapse toggle – always visible */}
                    <button
                        onClick={() => setIsCollapsed((c) => !c)}
                        className="shrink-0 h-6 w-6 flex items-center justify-center rounded text-muted-foreground hover:text-[#1a1a2e] hover:bg-[#f4f4f5] transition-colors cursor-pointer"
                        title={
                            isCollapsed ? 'Expand thread' : 'Collapse thread'
                        }
                    >
                        <ChevronDown
                            className={cn(
                                'h-3.5 w-3.5 transition-transform duration-200',
                                isCollapsed ? '' : 'rotate-180',
                            )}
                        />
                    </button>
                </div>

                {/* Hover actions for root comment – offset left of collapse button */}
                {!isCollapsed && (
                    <div
                        className={cn(
                            'absolute right-12 top-2 z-10',
                            'flex items-center gap-0.5 px-0.5 py-0.5',
                            'bg-background border border-[#e4e4e7] rounded-md shadow-sm',
                            'opacity-0 group-hover/root:opacity-100 transition-opacity duration-100',
                        )}
                    >
                        <Popover>
                            <PopoverTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-[#a1a1aa] hover:text-[#1a1a2e]"
                                    title="Add reaction"
                                >
                                    <SmilePlus className="h-3.5 w-3.5" />
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent
                                className="w-auto p-1"
                                side="top"
                                align="end"
                            >
                                <div className="flex gap-0.5">
                                    {[
                                        '👍',
                                        '👎',
                                        '😄',
                                        '🎉',
                                        '😕',
                                        '❤️',
                                        '🚀',
                                        '👀',
                                    ].map((emoji) => (
                                        <button
                                            key={emoji}
                                            onClick={() =>
                                                handleRootReaction(emoji)
                                            }
                                            className="p-1.5 hover:bg-[#f4f4f5] rounded text-base leading-none transition-colors cursor-pointer"
                                        >
                                            {emoji}
                                        </button>
                                    ))}
                                </div>
                            </PopoverContent>
                        </Popover>

                        {!isResolved && (
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-[#a1a1aa] hover:text-green-600"
                                onClick={handleResolve}
                                disabled={isSubmitting}
                                title="Resolve thread"
                            >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                            </Button>
                        )}

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-[#a1a1aa] hover:text-[#1a1a2e]"
                                >
                                    <MoreHorizontal className="h-3.5 w-3.5" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-36">
                                <DropdownMenuItem
                                    onClick={() => setIsEditingRoot(true)}
                                >
                                    <Edit2 className="h-3.5 w-3.5 mr-2" />
                                    Edit
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    className="text-destructive focus:text-destructive"
                                    onClick={handleDeleteRoot}
                                >
                                    <Trash2 className="h-3.5 w-3.5 mr-2" />
                                    Delete
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                )}
            </div>

            {/* ── Replies, resolution, reply input (hidden when collapsed) ── */}
            {!isCollapsed && (
                <>
                    {replies.map((reply, i) => (
                        <div
                            key={reply.id}
                            className="border-t border-[#e4e4e7]/40 px-4 py-3 animate-in fade-in slide-in-from-bottom-1 duration-150"
                        >
                            <CommentBubble
                                comment={{
                                    ...reply,
                                    comment:
                                        replyContentOverrides[reply.id] ??
                                        reply.comment,
                                }}
                                isResolutionTarget={
                                    isResolved && i === replies.length - 1
                                }
                                onUpdate={onUpdate}
                                taskId={taskId}
                                projectId={projectId}
                                onResolve={
                                    !isResolved ? handleResolve : undefined
                                }
                                mentionableUsers={mentionableUsers}
                                onDeleteReply={(replyId) =>
                                    setDeletedReplyIds((prev) =>
                                        new Set(prev).add(replyId),
                                    )
                                }
                                onUpdateReplyContent={(replyId, content) =>
                                    setReplyContentOverrides((prev) => ({
                                        ...prev,
                                        [replyId]: content,
                                    }))
                                }
                            />
                        </div>
                    ))}

                    {/* Resolution log */}
                    {isResolved && (
                        <div className="border-t border-[#e4e4e7]/40 px-4 py-2.5 flex items-center gap-2">
                            <div className="h-4 w-4 rounded-full bg-green-100 flex items-center justify-center shrink-0">
                                <Check className="h-2.5 w-2.5 text-green-600" />
                            </div>
                            <p className="text-xs text-muted-foreground flex-1">
                                {comment.resolvedBy?.firstName ? (
                                    <>
                                        <span className="font-medium text-[#27272a]">
                                            {comment.resolvedBy.firstName}
                                            {comment.resolvedBy.lastName
                                                ? ` ${comment.resolvedBy.lastName}`
                                                : ''}
                                        </span>
                                        {' resolved this thread'}
                                        {replies.length > 0 && (
                                            <>
                                                {' with '}
                                                <span className="font-medium text-[#27272a]">
                                                    {
                                                        replies[
                                                            replies.length - 1
                                                        ].user.firstName
                                                    }
                                                    &apos;s
                                                </span>
                                                {' comment'}
                                            </>
                                        )}
                                    </>
                                ) : (
                                    'Thread resolved'
                                )}
                            </p>
                            <button
                                onClick={handleReopen}
                                disabled={isSubmitting}
                                className="text-xs text-muted-foreground hover:text-[#1a1a2e] transition-colors flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                            >
                                <RotateCcw className="h-3 w-3" />
                                Reopen
                            </button>
                        </div>
                    )}

                    {/* Reply input */}
                    {!isResolved && (
                        <div
                            className="border-t border-[#e4e4e7]/40 px-4 py-2.5 cursor-text"
                            onClick={() => {
                                if (!isReplyFocused)
                                    replyInputRef.current?.focus();
                            }}
                        >
                            <div className="flex items-end gap-2">
                                <div className="flex-1 min-w-0">
                                    <RichCommentEditor
                                        ref={replyInputRef}
                                        onContentChange={(html, empty) => {
                                            setReplyContent(html);
                                            setIsReplyEmpty(empty);
                                        }}
                                        onFocus={() => setIsReplyFocused(true)}
                                        onBlur={(empty) => {
                                            if (empty) setIsReplyFocused(false);
                                        }}
                                        onSubmit={handleReply}
                                        onCancel={() => {
                                            replyInputRef.current?.clear();
                                            setIsReplyFocused(false);
                                        }}
                                        placeholder="Leave a reply…"
                                        showToolbar={isReplyFocused}
                                        mentionableUsers={mentionableUsers}
                                    />
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0 pb-0.5">
                                    <button
                                        className="text-muted-foreground hover:text-[#1a1a2e] transition-colors cursor-pointer"
                                        title="Attach file"
                                        tabIndex={-1}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onAttach?.();
                                        }}
                                    >
                                        <Paperclip className="h-4 w-4" />
                                    </button>
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleReply();
                                        }}
                                        disabled={isReplyEmpty || isSubmitting}
                                        className={cn(
                                            'h-6 w-6 rounded-full flex items-center justify-center transition-colors',
                                            isReplyEmpty || isSubmitting
                                                ? 'bg-muted text-muted-foreground cursor-not-allowed'
                                                : 'bg-[var(--accent-500)] text-white hover:bg-[#4a6f8a] cursor-pointer',
                                        )}
                                        title="Send reply (⌘↵)"
                                    >
                                        <ArrowUp className="h-3 w-3" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
