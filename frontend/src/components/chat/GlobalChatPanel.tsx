'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import {
    MessageSquare,
    X,
    Bot,
    Loader2,
    MapPin,
    SquarePen,
    Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
    agentTaskApi,
    chatApi,
    type ChatAgentTask,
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
import { ChatTurn, type Turn } from './ChatTurn';
import { InputBar } from './InputBar';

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

function turnFromAgentTask(task: ChatAgentTask): Turn {
    return {
        id: task.id,
        agentTaskId: task.id,
        prompt: task.prompt,
        response: task.response?.output ?? null,
        citations: task.citations ?? [],
        createdAt: task.createdAt,
        interrupted: task.status === 'INTERRUPTED',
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
 *   - First user prompt -> `chatApi.createConversation` -> server creates a
 *     ChatConversation + the first AgentTask, dispatches it, returns
 *     { conversation, agentTask }. AgentTask *is* the message -- prompt on
 *     `prompt`, response on `response.output`, citations as a relation.
 *   - Subsequent prompts -> `chatApi.sendMessage` against the same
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
            // Silent -- citations will appear on the next refresh.
        }
    }, [conversationId, getToken]);

    // Stream the active agent task. When it finishes, write the output
    // back into the matching Turn and clear `activeTaskId`.
    const {
        streamedText,
        reasoningText,
        isThinking,
        isStreaming,
        isInterrupted,
        error,
        toolUses,
        pendingHil,
        respondToHil,
        thinkingStartedAt,
        reasoningComplete,
        thinkingDuration,
    } = useAgentTaskSSE({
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
                // Silent -- citations will appear on the next refresh.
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
        onInterrupted: () => {
            setTurns((prev) =>
                prev.map((t) =>
                    t.agentTaskId === activeTaskId
                        ? {
                              ...t,
                              response: streamedText || t.response,
                              interrupted: true,
                          }
                        : t,
                ),
            );
            setActiveTaskId(null);
        },
    });

    // Auto-scroll to bottom when content changes
    useEffect(() => {
        if (scrollRef.current) {
            const viewport = scrollRef.current.querySelector(
                '[data-slot="scroll-area-viewport"]',
            );
            if (viewport) {
                viewport.scrollTop = viewport.scrollHeight;
            }
        }
    }, [turns, streamedText, reasoningText, toolUses.length]);

    /**
     * Stop the running task -- core-api marks it INTERRUPTED and emits an
     * `interrupted` SSE event which this hook consumes above.
     */
    const handleStop = useCallback(async () => {
        if (!activeTaskId) return;
        try {
            const token = await getToken();
            if (!token) return;
            await agentTaskApi.interruptTask(token, activeTaskId);
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : 'Failed to stop task';
            toast.error(msg);
        }
    }, [activeTaskId, getToken]);

    /**
     * Continue from an interrupted turn by sending a new chat message
     * with `previousTaskId` set.
     */
    const handleContinueFromInterrupted = useCallback(
        async (interruptedTaskId: string) => {
            if (!conversationId || activeTaskId) return;
            try {
                setIsSubmitting(true);
                const token = await getToken();
                if (!token) {
                    toast.error('Authentication required');
                    return;
                }

                const context: ChatTurnContext = {
                    externalSearchEnabled: externalSearch,
                    firmKnowledge,
                };
                if (pageContext.workspaceId)
                    context.workspaceId = pageContext.workspaceId;
                if (pageContext.projectId)
                    context.projectId = pageContext.projectId;
                if (pageContext.taskId) context.taskId = pageContext.taskId;

                const response = await chatApi.sendMessage(
                    token,
                    conversationId,
                    {
                        message: 'Continue from where you left off.',
                        context,
                        previousTaskId: interruptedTaskId,
                    },
                );
                if (!response.data) throw new Error('No response data');

                const { agentTask } = response.data;
                setTurns((prev) => [...prev, turnFromAgentTask(agentTask)]);
                setActiveTaskId(agentTask.id);
            } catch (err) {
                const msg =
                    err instanceof Error ? err.message : 'Failed to continue';
                toast.error(msg);
            } finally {
                setIsSubmitting(false);
            }
        },
        [
            conversationId,
            activeTaskId,
            externalSearch,
            firmKnowledge,
            pageContext,
            getToken,
        ],
    );

    const handleHilSubmit = useCallback(
        async (response: unknown) => {
            try {
                await respondToHil(response);
            } catch (err) {
                const msg =
                    err instanceof Error
                        ? err.message
                        : 'Failed to send response';
                toast.error(msg);
            }
        },
        [respondToHil],
    );

    const handleSend = useCallback(async () => {
        if (!input.trim() || isSubmitting || activeTaskId) return;
        const prompt = input.trim();
        setInput('');

        // Optimistic Turn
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
                            onStop={handleStop}
                            isRunning={Boolean(activeTaskId)}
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
                            turns.map((turn) => (
                                <ChatTurn
                                    key={turn.id}
                                    turn={turn}
                                    isActive={
                                        turn.agentTaskId === activeTaskId &&
                                        activeTaskId !== null
                                    }
                                    isLastTurn={
                                        turn.id === turns[turns.length - 1]?.id
                                    }
                                    hasActiveTask={Boolean(activeTaskId)}
                                    hasConversation={Boolean(conversationId)}
                                    streamedText={streamedText}
                                    reasoningText={reasoningText}
                                    isThinking={isThinking}
                                    isStreaming={isStreaming}
                                    isInterrupted={isInterrupted}
                                    thinkingStartedAt={thinkingStartedAt}
                                    reasoningComplete={reasoningComplete}
                                    thinkingDuration={thinkingDuration}
                                    toolUses={toolUses}
                                    pendingHil={pendingHil}
                                    error={error}
                                    onHilSubmit={handleHilSubmit}
                                    onContinue={handleContinueFromInterrupted}
                                    isSubmitting={isSubmitting}
                                />
                            ))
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
                        onStop={handleStop}
                        isRunning={Boolean(activeTaskId)}
                        disabled={isSubmitting || Boolean(activeTaskId)}
                    />
                </div>
            )}
        </div>
    );
}
