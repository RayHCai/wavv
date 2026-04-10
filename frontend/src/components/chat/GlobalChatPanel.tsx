'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import {
    MessageSquare,
    X,
    Send,
    Globe,
    Bot,
    Loader2,
    MapPin,
    SquarePen,
    Trash2,
    Paperclip,
    Building2,
    FileText,
} from 'lucide-react';
import { toast } from 'sonner';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    chatApi,
    type ChatAgentTask,
    type Citation,
    type ChatTurnContext,
} from '@/lib/api';
import { useChatPanel } from '@/contexts/ChatPanelContext';
import { useAgentTaskSSE } from '@/hooks/useAgentTaskSSE';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

function contextLabel(type: string): string {
    switch (type) {
        case 'workspace':
            return 'Workspace';
        case 'project':
            return 'Project';
        case 'task':
            return 'Task';
        case 'tax-library':
            return 'Tax Library';
        default:
            return 'General';
    }
}

/**
 * One turn in the thread. Backed by a ChatAgentTask server-side.
 *
 * Ephemeral turns — the ones we optimistically render before the server
 * has acknowledged the POST — use a local id and no agentTaskId. Once the
 * POST resolves we swap in the persisted task's id.
 */
interface Turn {
    /** Local id while optimistic; AgentTask.id once persisted. */
    id: string;
    agentTaskId: string | null;
    prompt: string;
    response: string | null;
    citations: Citation[];
    createdAt: string;
    error?: string;
}

function turnFromAgentTask(task: ChatAgentTask): Turn {
    return {
        id: task.id,
        agentTaskId: task.id,
        prompt: task.prompt,
        response: task.response?.output ?? null,
        citations: task.citations ?? [],
        createdAt: task.createdAt,
    };
}

/** Floating action button to toggle the chat side panel */
export function GlobalChatFab() {
    const { isOpen, toggleChat } = useChatPanel();

    if (isOpen) return null;

    return (
        <TooltipProvider delayDuration={300}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        onClick={toggleChat}
                        size="icon"
                        className="fixed bottom-5 right-5 z-50 h-11 w-11 rounded-xl transition-all duration-200 bg-(--accent) text-white shadow-[0_2px_16px_rgba(90,127,154,0.2)] hover:bg-accent-light hover:shadow-[0_4px_20px_rgba(90,127,154,0.3)] hover:scale-105"
                        aria-label="Open chat"
                    >
                        <MessageSquare className="h-4.5 w-4.5" />
                    </Button>
                </TooltipTrigger>
                <TooltipContent side="left">
                    <p>Open chat</p>
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

/**
 * Persisted chat side panel.
 *
 * Architecture:
 *   - First user prompt → `chatApi.createConversation` → server creates a
 *     ChatConversation + the first AgentTask, dispatches it, returns
 *     { conversation, agentTask }. AgentTask *is* the message — prompt on
 *     `prompt`, response on `response.output`, citations as a relation.
 *   - Subsequent prompts → `chatApi.sendMessage` against the same
 *     conversationId; server creates a fresh AgentTask tied to the
 *     conversation.
 *   - Each turn streams via `useAgentTaskSSE(agentTask.id)`. When the
 *     stream completes, the server has already persisted `response` and
 *     `citations`, so a re-fetch mirrors them onto the local Turn.
 */
export function GlobalChatPanel() {
    const { getToken } = useAuth();
    const { isOpen, closeChat, pageContext, activeConversationId, openChat } =
        useChatPanel();

    const [conversationId, setConversationId] = useState<string | null>(null);
    const [turns, setTurns] = useState<Turn[]>([]);
    const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
    const [input, setInput] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isLoadingConversation, setIsLoadingConversation] = useState(false);
    const [externalSearch, setExternalSearch] = useState(false);
    const [firmKnowledge, setFirmKnowledge] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    // Auto-resize textarea
    useEffect(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
        }
    }, [input]);

    // Auto-scroll to bottom
    useEffect(() => {
        if (scrollRef.current) {
            const viewport = scrollRef.current.querySelector(
                '[data-slot="scroll-area-viewport"]',
            );
            if (viewport) {
                viewport.scrollTop = viewport.scrollHeight;
            }
        }
    }, [turns]);

    // Load an existing conversation when the panel is opened with one
    // selected from the sidebar.
    useEffect(() => {
        if (!activeConversationId) return;
        if (conversationId === activeConversationId) return;

        let cancelled = false;
        const load = async () => {
            setIsLoadingConversation(true);
            try {
                const token = await getToken();
                if (!token || cancelled) return;
                const response = await chatApi.getConversation(
                    token,
                    activeConversationId,
                );
                if (cancelled || !response.data) return;

                const loaded = response.data.agentTasks.map(turnFromAgentTask);
                setConversationId(response.data.id);
                setTurns(loaded);

                // If the most recent turn is still running, resume streaming.
                const last = loaded[loaded.length - 1];
                if (last && last.response === null && last.agentTaskId) {
                    setActiveTaskId(last.agentTaskId);
                }
            } catch {
                toast.error('Failed to load conversation');
            } finally {
                if (!cancelled) setIsLoadingConversation(false);
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [activeConversationId, conversationId, getToken]);

    /** Re-fetch the open conversation and merge server state into Turns. */
    const refreshActiveConversation = useCallback(async () => {
        if (!conversationId) return;
        try {
            const token = await getToken();
            if (!token) return;
            const response = await chatApi.getConversation(
                token,
                conversationId,
            );
            if (response.data) {
                setTurns(response.data.agentTasks.map(turnFromAgentTask));
            }
        } catch {
            // Silent — citations will appear on the next refresh.
        }
    }, [conversationId, getToken]);

    // Stream the active agent task. When it finishes, write the output
    // back into the matching Turn and clear `activeTaskId`. The server
    // has already persisted `response` and citations on its side — we
    // re-fetch once to pick up the persisted citations.
    const { streamedText, isThinking, isStreaming, error } = useAgentTaskSSE({
        taskId: activeTaskId ?? '',
        enabled: Boolean(activeTaskId),
        onDone: (output) => {
            setTurns((prev) =>
                prev.map((t) =>
                    t.agentTaskId === activeTaskId
                        ? { ...t, response: output }
                        : t,
                ),
            );
            refreshActiveConversation().catch(() => {
                // Silent — citations will appear on the next refresh.
            });
            setActiveTaskId(null);
        },
        onError: (err) => {
            setTurns((prev) =>
                prev.map((t) =>
                    t.agentTaskId === activeTaskId ? { ...t, error: err } : t,
                ),
            );
            setActiveTaskId(null);
            toast.error('Agent task failed');
        },
    });

    const handleSend = useCallback(async () => {
        if (!input.trim() || isSubmitting || activeTaskId) return;
        const prompt = input.trim();
        setInput('');

        // Optimistic Turn — replaced with the persisted AgentTask once
        // the server responds.
        const localId = `local-${Date.now()}`;
        const optimisticTurn: Turn = {
            id: localId,
            agentTaskId: null,
            prompt,
            response: null,
            citations: [],
            createdAt: new Date().toISOString(),
        };
        setTurns((prev) => [...prev, optimisticTurn]);

        try {
            setIsSubmitting(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            // Per-turn context — agent runtime decides what to do with it.
            const context: ChatTurnContext = {
                externalSearchEnabled: externalSearch,
                firmKnowledge,
            };
            if (pageContext.workspaceId)
                context.workspaceId = pageContext.workspaceId;
            if (pageContext.projectId)
                context.projectId = pageContext.projectId;
            if (pageContext.taskId) context.taskId = pageContext.taskId;

            if (!conversationId) {
                // First turn — create the conversation.
                const response = await chatApi.createConversation(token, {
                    message: prompt,
                    context,
                });
                if (!response.data) throw new Error('No response data');

                const { conversation, agentTask } = response.data;
                setConversationId(conversation.id);
                setTurns((prev) =>
                    prev.map((t) =>
                        t.id === localId ? turnFromAgentTask(agentTask) : t,
                    ),
                );
                setActiveTaskId(agentTask.id);
            } else {
                // Subsequent turn — append to existing conversation.
                const response = await chatApi.sendMessage(
                    token,
                    conversationId,
                    { message: prompt, context },
                );
                if (!response.data) throw new Error('No response data');

                const { agentTask } = response.data;
                setTurns((prev) =>
                    prev.map((t) =>
                        t.id === localId ? turnFromAgentTask(agentTask) : t,
                    ),
                );
                setActiveTaskId(agentTask.id);
            }
        } catch (err) {
            const errMsg =
                err instanceof Error ? err.message : 'Failed to send message';
            toast.error(errMsg);
            setTurns((prev) => prev.filter((t) => t.id !== localId));
            setInput(prompt);
        } finally {
            setIsSubmitting(false);
        }
    }, [
        input,
        isSubmitting,
        activeTaskId,
        conversationId,
        externalSearch,
        firmKnowledge,
        pageContext,
        getToken,
    ]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const handleNewChat = () => {
        // Re-open the panel with no active conversation, which clears
        // local state and lets the user start fresh.
        setTurns([]);
        setConversationId(null);
        setActiveTaskId(null);
        setInput('');
        openChat();
    };

    const handleDeleteConversation = useCallback(async () => {
        if (!conversationId) return;
        try {
            const token = await getToken();
            if (!token) return;
            await chatApi.deleteConversation(token, conversationId);
            toast.success('Conversation deleted');
            // Reset to fresh state — same as handleNewChat below.
            setTurns([]);
            setConversationId(null);
            setActiveTaskId(null);
            setInput('');
            openChat();
        } catch {
            toast.error('Failed to delete conversation');
        }
    }, [conversationId, getToken, openChat]);

    if (!isOpen) return null;

    return (
        <div className="flex flex-col h-full bg-dashboard-surface border-l border-dashboard-border">
            {/* Header */}
            <div className="flex items-center justify-between px-4.5 py-2 border-b border-dashboard-border bg-white shrink-0">
                <div className="flex items-center gap-2.5">
                    <div className="flex items-center justify-center h-6 w-6 rounded-lg bg-accent-subtle">
                        <Bot className="h-3.5 w-3.5 text-(--accent)" />
                    </div>
                    <span className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                        Wavv Assistant
                    </span>
                </div>
                <div className="flex items-center gap-0.5">
                    {conversationId && (
                        <TooltipProvider delayDuration={300}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-dashboard-text-muted hover:text-dashboard-text-body hover:bg-accent-hover"
                                        onClick={handleNewChat}
                                    >
                                        <SquarePen className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>New chat</p>
                                </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-dashboard-text-muted hover:text-destructive hover:bg-accent-hover"
                                        onClick={handleDeleteConversation}
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Delete conversation</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    )}
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-dashboard-text-muted hover:text-dashboard-text-body hover:bg-accent-hover"
                        onClick={closeChat}
                        aria-label="Close chat panel"
                    >
                        <X className="h-3.5 w-3.5" />
                    </Button>
                </div>
            </div>

            {/* Context badge */}
            {pageContext.type !== 'general' && (
                <div className="px-4.5 py-1.5 border-b border-dashboard-border-light bg-accent-subtle/50 shrink-0">
                    <Badge
                        variant="outline"
                        className="font-sans text-[9px] font-medium gap-1 text-(--accent) bg-transparent border-transparent px-0 py-0 h-auto"
                    >
                        <MapPin className="h-2.5 w-2.5" />
                        {contextLabel(pageContext.type)}
                        {pageContext.label && `: ${pageContext.label}`}
                    </Badge>
                </div>
            )}

            {/* Empty state vs. message list */}
            {turns.length === 0 && !isLoadingConversation ? (
                <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-3">
                    <div className="h-14 w-14 rounded-2xl bg-accent-subtle flex items-center justify-center mb-4">
                        <MessageSquare className="h-7 w-7 text-(--accent)" />
                    </div>
                    <p className="font-sans text-[16px] font-semibold text-dashboard-text-primary tracking-tight">
                        Ask anything
                    </p>
                    <p className="font-sans text-[12px] text-dashboard-text-muted mt-1.5 mb-6 max-w-55 text-center">
                        {pageContext.type !== 'general'
                            ? `Context: ${contextLabel(pageContext.type)}${pageContext.label ? ` - ${pageContext.label}` : ''}`
                            : 'Start a conversation with Wavv Assistant'}
                    </p>
                    <div className="w-full max-w-sm">
                        <InputBar
                            input={input}
                            setInput={setInput}
                            textareaRef={textareaRef}
                            fileInputRef={fileInputRef}
                            externalSearch={externalSearch}
                            setExternalSearch={setExternalSearch}
                            firmKnowledge={firmKnowledge}
                            setFirmKnowledge={setFirmKnowledge}
                            onKeyDown={handleKeyDown}
                            onSend={handleSend}
                            disabled={isSubmitting || Boolean(activeTaskId)}
                        />
                    </div>
                </div>
            ) : (
                <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
                    <div className="p-4.5 space-y-3">
                        {isLoadingConversation && turns.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-12">
                                <Loader2 className="h-5 w-5 animate-spin text-dashboard-text-muted" />
                                <p className="font-sans text-[11px] text-dashboard-text-muted mt-2">
                                    Loading conversation...
                                </p>
                            </div>
                        ) : (
                            turns.map((turn) => {
                                const isActive =
                                    turn.agentTaskId === activeTaskId &&
                                    activeTaskId !== null;
                                const liveText = isActive
                                    ? streamedText
                                    : turn.response;
                                const liveThinking = isActive && isThinking;
                                const liveStreaming = isActive && isStreaming;
                                const liveError =
                                    turn.error ?? (isActive ? error : null);

                                return (
                                    <div key={turn.id} className="space-y-2">
                                        {/* User message */}
                                        <div className="flex justify-end">
                                            <div className="max-w-[80%] px-3 py-2 rounded-xl rounded-br-sm bg-(--accent) text-white font-sans text-[12px] leading-relaxed">
                                                {turn.prompt}
                                            </div>
                                        </div>

                                        {/* Assistant response */}
                                        {liveError ? (
                                            <div className="flex gap-2.5 items-start">
                                                <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 mt-0.5">
                                                    <Bot className="h-3 w-3 text-(--accent)" />
                                                </div>
                                                <span className="font-sans text-[11px] text-destructive">
                                                    {liveError}
                                                </span>
                                            </div>
                                        ) : liveText ? (
                                            <div className="flex gap-2.5">
                                                <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 mt-0.5">
                                                    <Bot className="h-3 w-3 text-(--accent)" />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <div className="prose prose-sm dark:prose-invert max-w-none font-sans text-[12px] leading-relaxed text-dashboard-text-body [&_p]:mb-1.5 [&_p:last-child]:mb-0 [&_ul]:my-1 [&_li]:my-0 prose-code:text-[11px] prose-code:bg-accent-subtle prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:text-(--accent) prose-a:text-(--accent) prose-strong:text-dashboard-text-primary">
                                                        <ReactMarkdown
                                                            remarkPlugins={[
                                                                remarkGfm,
                                                            ]}
                                                        >
                                                            {liveText}
                                                        </ReactMarkdown>
                                                        {liveStreaming && (
                                                            <span className="inline-block w-1.5 h-3 ml-0.5 bg-(--accent) animate-pulse" />
                                                        )}
                                                    </div>
                                                    {turn.citations.length >
                                                        0 && (
                                                        <CitationList
                                                            citations={
                                                                turn.citations
                                                            }
                                                        />
                                                    )}
                                                </div>
                                            </div>
                                        ) : liveThinking ||
                                          turn.agentTaskId === null ? (
                                            <div className="flex gap-2.5 items-center">
                                                <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0">
                                                    <Bot className="h-3 w-3 text-(--accent)" />
                                                </div>
                                                <div className="flex items-center gap-1.5">
                                                    <Loader2 className="h-3 w-3 animate-spin text-(--accent)" />
                                                    <span className="font-sans text-[11px] text-dashboard-text-muted">
                                                        {liveThinking
                                                            ? 'Thinking...'
                                                            : 'Starting...'}
                                                    </span>
                                                </div>
                                            </div>
                                        ) : null}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </ScrollArea>
            )}

            {/* Input at bottom once a conversation has started */}
            {(turns.length > 0 || isLoadingConversation) && (
                <div className="px-3 py-1.5 shrink-0 bg-white border-t border-dashboard-border">
                    <InputBar
                        input={input}
                        setInput={setInput}
                        textareaRef={textareaRef}
                        fileInputRef={fileInputRef}
                        externalSearch={externalSearch}
                        setExternalSearch={setExternalSearch}
                        firmKnowledge={firmKnowledge}
                        setFirmKnowledge={setFirmKnowledge}
                        onKeyDown={handleKeyDown}
                        onSend={handleSend}
                        disabled={isSubmitting || Boolean(activeTaskId)}
                    />
                </div>
            )}
        </div>
    );
}

/**
 * Render the inline citations attached to an assistant response. Each
 * citation is one chunk the agent retrieved while answering — chip layout
 * keeps things compact while still surfacing document name + page.
 */
function CitationList({ citations }: { citations: Citation[] }) {
    return (
        <div className="mt-2 flex flex-wrap gap-1">
            {citations.map((c) => {
                const label =
                    c.documentName ?? c.documentId ?? c.chunkId.slice(0, 8);
                const page =
                    c.pageNumber !== null && c.pageNumber !== undefined
                        ? ` p.${c.pageNumber}`
                        : '';
                const tooltipText = c.snippet ?? `Chunk ${c.chunkId}`;
                return (
                    <TooltipProvider key={c.id} delayDuration={200}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span className="inline-flex items-center gap-1 rounded-full border border-dashboard-border bg-white px-1.5 py-0.5 text-[10px] font-medium text-dashboard-text-body cursor-default">
                                    <FileText className="h-2.5 w-2.5 text-dashboard-text-muted" />
                                    <span className="max-w-32 truncate">
                                        {label}
                                        {page}
                                    </span>
                                </span>
                            </TooltipTrigger>
                            <TooltipContent
                                side="top"
                                className="max-w-xs text-[10px]"
                            >
                                {tooltipText}
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                );
            })}
        </div>
    );
}

interface InputBarProps {
    input: string;
    setInput: (v: string) => void;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    fileInputRef: React.RefObject<HTMLInputElement | null>;
    externalSearch: boolean;
    setExternalSearch: (v: boolean) => void;
    firmKnowledge: boolean;
    setFirmKnowledge: (v: boolean) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
    onSend: () => void;
    disabled: boolean;
}

/**
 * Shared input row. Extracted because it renders in two places: the empty
 * state (centered) and the bottom of the message list (anchored).
 */
function InputBar({
    input,
    setInput,
    textareaRef,
    fileInputRef,
    externalSearch,
    setExternalSearch,
    firmKnowledge,
    setFirmKnowledge,
    onKeyDown,
    onSend,
    disabled,
}: InputBarProps) {
    return (
        <div className="bg-accent-subtle/50 border border-dashboard-border rounded-lg px-2 py-0.5 focus-within:border-(--accent) transition-colors">
            <div className="flex items-end gap-1.5">
                <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder="Ask me anything..."
                    disabled={disabled}
                    rows={1}
                    className="flex-1 min-h-6 max-h-24 resize-none bg-transparent border-0 font-sans text-[12px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:ring-0 overflow-y-auto py-1"
                />
                <Button
                    onClick={onSend}
                    size="icon"
                    disabled={!input.trim() || disabled}
                    className="shrink-0 h-6 w-6 rounded-full bg-(--accent) text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                >
                    {disabled ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                        <Send className="h-3 w-3" />
                    )}
                </Button>
            </div>
            <div className="flex items-center gap-1.5 pt-0.5 pb-1">
                <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                            toast.info(
                                `File "${file.name}" selected — file upload coming soon`,
                            );
                        }
                        e.target.value = '';
                    }}
                />
                <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                        'border-dashboard-border text-dashboard-text-muted hover:bg-accent-subtle hover:text-dashboard-text-body',
                    )}
                >
                    <Paperclip className="h-2.5 w-2.5" />
                    Files
                </button>
                <button
                    type="button"
                    onClick={() => setFirmKnowledge(!firmKnowledge)}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                        firmKnowledge
                            ? 'border-(--accent) bg-(--accent) text-white'
                            : 'border-dashboard-border text-dashboard-text-muted hover:bg-accent-subtle hover:text-dashboard-text-body',
                    )}
                >
                    <Building2 className="h-2.5 w-2.5" />
                    Firm Knowledge
                </button>
                <button
                    type="button"
                    onClick={() => setExternalSearch(!externalSearch)}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                        externalSearch
                            ? 'border-(--accent) bg-(--accent) text-white'
                            : 'border-dashboard-border text-dashboard-text-muted hover:bg-accent-subtle hover:text-dashboard-text-body',
                    )}
                >
                    <Globe className="h-2.5 w-2.5" />
                    Web Search
                </button>
            </div>
        </div>
    );
}
