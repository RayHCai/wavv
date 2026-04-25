'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import {
    MessageSquare,
    X,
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
import { enrichTurnsWithEvents } from '@/lib/chat/reconstruct-events';
import { useAgentTaskSSE, type DoneSnapshot } from '@/hooks/useAgentTaskSSE';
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

/**
 * Extract the human-readable answer from a response string that may be
 * a raw JSON AgentOutput envelope (`{"output_text": "...", ...}`).
 * Returns the original string when it isn't JSON or lacks `output_text`.
 */
function extractOutputText(raw: string): string {
    if (!raw.startsWith('{')) return raw;
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.output_text === 'string') return parsed.output_text;
    } catch {
        /* not JSON — return as-is */
    }
    return raw;
}

function turnFromAgentTask(task: ChatAgentTask): Turn {
    const rawOutput = task.response?.output ?? null;
    return {
        id: task.id,
        agentTaskId: task.id,
        prompt: task.prompt,
        response: rawOutput ? extractOutputText(rawOutput) : null,
        citations: task.citations ?? [],
        createdAt: task.createdAt,
        interrupted: task.status === 'INTERRUPTED',
        outputDocument: task.outputDocument ?? null,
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
                        className="fixed bottom-5 right-5 z-50 h-10 w-10 rounded-lg transition-all duration-200 bg-primary text-white hover:bg-accent-500 hover:scale-105"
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

                // Enrich completed turns with reasoning chain data
                // from persisted events (non-blocking background fetch).
                enrichTurnsWithEvents(loaded, getToken).then((enriched) => {
                    if (cancelled) return;
                    setTurns((prev) => {
                        const enrichMap = new Map(
                            enriched
                                .filter((t) => t.agentTaskId)
                                .map((t) => [t.agentTaskId, t]),
                        );
                        return prev.map((t) => {
                            const e = t.agentTaskId
                                ? enrichMap.get(t.agentTaskId)
                                : undefined;
                            return e
                                ? {
                                      ...t,
                                      toolUses: e.toolUses,
                                      reasoningText: e.reasoningText,
                                      thinkingDuration: e.thinkingDuration,
                                  }
                                : t;
                        });
                    });
                });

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

    /** Re-fetch the open conversation and merge server state into Turns.
     *  Preserves reasoning/tool data from SSE snapshots or event enrichment. */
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
                const fresh = response.data.agentTasks.map(turnFromAgentTask);
                setTurns((prev) => {
                    const enrichedMap = new Map<
                        string,
                        Pick<
                            Turn,
                            'toolUses' | 'reasoningText' | 'thinkingDuration'
                        >
                    >();
                    for (const t of prev) {
                        if (t.agentTaskId && (t.toolUses || t.reasoningText)) {
                            enrichedMap.set(t.agentTaskId, {
                                toolUses: t.toolUses,
                                reasoningText: t.reasoningText,
                                thinkingDuration: t.thinkingDuration,
                            });
                        }
                    }
                    return fresh.map((t) => {
                        const saved = t.agentTaskId
                            ? enrichedMap.get(t.agentTaskId)
                            : undefined;
                        return saved ? { ...t, ...saved } : t;
                    });
                });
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
        onDone: (output, snapshot: DoneSnapshot) => {
            const cleaned = extractOutputText(output);
            setTurns((prev) =>
                prev.map((t) =>
                    t.agentTaskId === activeTaskId
                        ? {
                              ...t,
                              response: cleaned,
                              toolUses: snapshot.toolUses,
                              reasoningText: snapshot.reasoningText,
                              thinkingDuration: snapshot.thinkingDuration,
                          }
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

    // Polling fallback — if SSE does not deliver the terminal event
    // (e.g. multi-instance deployment where in-memory broadcasts are
    // local to a single process), periodically check the task status
    // against the DB and reconcile.
    useEffect(() => {
        if (!activeTaskId) return;

        let cancelled = false;

        const poll = async () => {
            if (cancelled) return;
            try {
                const token = await getToken();
                if (!token || cancelled) return;
                const res = await agentTaskApi.getAgentTaskById(
                    token,
                    activeTaskId,
                );
                if (!res.data || cancelled) return;

                const task = res.data;
                const isTerminal =
                    task.status === 'COMPLETED' ||
                    task.status === 'FAILED' ||
                    task.status === 'INTERRUPTED';
                if (!isTerminal) return;

                // SSE already handled it — activeTaskId would have been
                // cleared, unmounting this effect. If we reach here the
                // live broadcast was missed.
                if (task.status === 'COMPLETED' && task.response) {
                    const output = extractOutputText(task.response.output);
                    setTurns((prev) =>
                        prev.map((t) =>
                            t.agentTaskId === activeTaskId
                                ? { ...t, response: output }
                                : t,
                        ),
                    );
                } else if (task.status === 'FAILED') {
                    setTurns((prev) =>
                        prev.map((t) =>
                            t.agentTaskId === activeTaskId
                                ? { ...t, error: 'Task failed' }
                                : t,
                        ),
                    );
                } else if (task.status === 'INTERRUPTED') {
                    setTurns((prev) =>
                        prev.map((t) =>
                            t.agentTaskId === activeTaskId
                                ? { ...t, interrupted: true }
                                : t,
                        ),
                    );
                }

                refreshActiveConversation().catch(() => {});
                setActiveTaskId(null);
            } catch {
                // Silent — polling is best-effort
            }
        };

        const timer = setInterval(poll, 4000);

        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [activeTaskId, getToken, refreshActiveConversation]);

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

                const context: ChatTurnContext = {};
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
        [conversationId, activeTaskId, pageContext, getToken],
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

            const context: ChatTurnContext = {};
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
        <div className="flex flex-col h-full bg-white border-l border-gray-200">
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100 bg-white shrink-0">
                <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold tracking-tight text-gray-800">
                        Wavv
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
                                        className="h-7 w-7 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg"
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
                                        className="h-7 w-7 text-gray-500 hover:text-destructive hover:bg-gray-100 rounded-lg"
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
                        className="h-7 w-7 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg"
                        onClick={closeChat}
                        aria-label="Close chat panel"
                    >
                        <X className="h-3.5 w-3.5" />
                    </Button>
                </div>
            </div>

            {/* Context badge */}
            {pageContext.type !== 'general' && (
                <div className="px-4 py-1.5 border-b border-gray-100 bg-gray-50/50 shrink-0">
                    <Badge
                        variant="outline"
                        className="font-sans text-xs font-medium gap-1 text-accent-600 bg-accent-50 border-transparent px-1.5 py-0.5 h-auto"
                    >
                        <MapPin className="h-2.5 w-2.5" />
                        {contextLabel(pageContext.type)}
                        {pageContext.label && `: ${pageContext.label}`}
                    </Badge>
                </div>
            )}

            {/* Empty state vs. message list */}
            {turns.length === 0 && !isLoadingConversation ? (
                <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-4">
                    <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center mb-4">
                        <span className="text-white italic text-sm">w</span>
                    </div>
                    <p className="font-sans text-sm font-semibold text-gray-800 tracking-tight">
                        How can I help you?
                    </p>
                    <p className="font-sans text-xs text-gray-500 mt-1.5 max-w-[195px] text-center leading-normal">
                        {pageContext.type !== 'general'
                            ? `Context: ${contextLabel(pageContext.type)}${pageContext.label ? ` - ${pageContext.label}` : ''}`
                            : 'Ask anything about your workspace'}
                    </p>
                </div>
            ) : (
                <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
                    <div className="px-3 py-4 space-y-4">
                        {isLoadingConversation && turns.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-10">
                                <Loader2 className="h-5 w-5 animate-spin text-gray-500" />
                                <p className="font-sans text-[11px] text-gray-500 mt-2">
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

            {/* Input always at bottom */}
            <div className="px-3 py-2.5 shrink-0 bg-white border-t border-gray-100">
                <InputBar
                    input={input}
                    setInput={setInput}
                    textareaRef={textareaRef}
                    fileInputRef={fileInputRef}
                    onKeyDown={handleKeyDown}
                    onSend={handleSend}
                    onStop={handleStop}
                    isRunning={Boolean(activeTaskId)}
                    disabled={isSubmitting || Boolean(activeTaskId)}
                />
            </div>
        </div>
    );
}
