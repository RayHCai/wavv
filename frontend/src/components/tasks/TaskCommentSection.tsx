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
    SmilePlus,
    ArrowUp,
    CheckCircle2,
    MoreHorizontal,
    RotateCcw,
    Check,
    X,
    Edit2,
    Trash2,
    Paperclip,
    Bold,
    Italic,
    Underline,
    Strikethrough,
    ChevronDown,
} from 'lucide-react';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
    type Comment,
    type User,
    type TaskCommentReaction,
    taskCommentApi,
} from '@/lib/api';
import { useUser } from '@/contexts/UserContext';
import { useAuth } from '@clerk/nextjs';
import { toast } from 'sonner';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { formatRelativeTime } from '@/lib/dateUtils';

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

export interface RichEditorHandle {
    clear: () => void;
    focus: () => void;
}

export const RichCommentEditor = forwardRef<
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
    isProjectLocked = false,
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
    isProjectLocked?: boolean;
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
        } catch {
            // Re-fetch to restore the comment on failure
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

    const isOptimistic = comment.id.startsWith('optimistic-');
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
                    <div>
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
                        <div className="flex items-center justify-end gap-1.5 mt-2">
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2.5 text-xs text-muted-foreground"
                                onClick={() => setIsEditing(false)}
                            >
                                <X className="h-3 w-3 mr-1" />
                                Cancel
                            </Button>
                            <Button
                                size="sm"
                                className="h-7 px-2.5 text-xs"
                                disabled={isEditEmpty}
                                onClick={handleSaveEdit}
                            >
                                <Check className="h-3 w-3 mr-1" />
                                Save
                            </Button>
                        </div>
                    </div>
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

            {/* Hover action pill – hidden for optimistic (unsaved) comments or locked projects */}
            {!isOptimistic && !isProjectLocked && (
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
                            <DropdownMenuItem
                                onClick={() => setIsEditing(true)}
                            >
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
            )}
        </div>
    );
}

// ─── CommentThread ─────────────────────────────────────────────────────────────
// Linear-style card: root comment -> replies -> reply input. Collapsible.
export function CommentThread({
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
    isProjectLocked = false,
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
    isProjectLocked?: boolean;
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
        } catch {
            // Re-fetch to restore the comment on failure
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

    const isOptimistic = comment.id.startsWith('optimistic-');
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
            const result = await taskCommentApi.createComment(
                token,
                projectId,
                taskId,
                { comment: content, parentId: comment.id },
            );
            // Swap optimistic reply with real server data
            const server = result.data as
                | (Comment & { createdBy?: User })
                | undefined;
            if (server?.id) {
                setLocalReplies((prev) =>
                    prev.map((r) =>
                        r.id === optimisticId
                            ? {
                                  ...r,
                                  id: server.id,
                                  createdAt: server.createdAt || r.createdAt,
                                  updatedAt: server.updatedAt || r.updatedAt,
                                  user: server.createdBy || r.user,
                              }
                            : r,
                    ),
                );
            } else {
                onUpdate();
            }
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
                                    <div>
                                        <RichCommentEditor
                                            ref={editRootRef}
                                            initialContent={
                                                comment.comment || ''
                                            }
                                            onContentChange={(html, empty) => {
                                                setEditRootContent(html);
                                                setIsEditRootEmpty(empty);
                                            }}
                                            onSubmit={handleSaveRootEdit}
                                            onCancel={() =>
                                                setIsEditingRoot(false)
                                            }
                                            showToolbar
                                            mentionableUsers={mentionableUsers}
                                        />
                                        <div className="flex items-center justify-end gap-1.5 mt-2">
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="h-7 px-2.5 text-xs text-muted-foreground"
                                                onClick={() =>
                                                    setIsEditingRoot(false)
                                                }
                                            >
                                                <X className="h-3 w-3 mr-1" />
                                                Cancel
                                            </Button>
                                            <Button
                                                size="sm"
                                                className="h-7 px-2.5 text-xs"
                                                disabled={isEditRootEmpty}
                                                onClick={handleSaveRootEdit}
                                            >
                                                <Check className="h-3 w-3 mr-1" />
                                                Save
                                            </Button>
                                        </div>
                                    </div>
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
                {!isCollapsed && !isOptimistic && !isProjectLocked && (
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
                                isProjectLocked={isProjectLocked}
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
                    {!isResolved && !isProjectLocked && (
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
                                        placeholder="Leave a reply"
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
