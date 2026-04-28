'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useUser as useDbUser } from '@/contexts/UserContext';
import { toast } from 'sonner';
import {
    agentTaskApi,
    chatApi,
    type ChatAgentTask,
    type ChatTurnContext,
    type Citation,
} from '@/lib/api';
import {
    useChatPanel,
    type PageChatContext,
} from '@/contexts/ChatPanelContext';
import { useSidebarRefresh } from '@/contexts/SidebarContext';
import { enrichTurnsWithEvents } from '@/lib/chat/reconstruct-events';
import { getErrorMessage } from '@/lib/errorUtils';
import { useAgentTaskSSE, type DoneSnapshot } from '@/hooks/useAgentTaskSSE';
import { type Turn } from '@/components/chat/ChatTurn';
import { type ScopeTag } from '@/components/chat/InputBar';
import { type AttachedDocument } from '@/components/documents/DocumentAttachment';

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Extract the human-readable answer from a response string that may be
 * a raw JSON AgentOutput envelope (`{"output_text": "...", ...}`).
 * Returns the original string when it isn't JSON or lacks `output_text`.
 */
export function extractOutputText(raw: string): string {
    if (!raw.startsWith('{')) return raw;
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.output_text === 'string') return parsed.output_text;
    } catch {
        /* not JSON — return as-is */
    }
    return raw;
}

export function turnFromAgentTask(task: ChatAgentTask): Turn {
    const rawOutput = task.response?.output ?? null;
    let errorStr: string | undefined;

    if (task.status === 'FAILED') {
        errorStr = 'Something went wrong';
        if (rawOutput) {
            try {
                const obj = JSON.parse(rawOutput);
                if (obj?.error?.message) errorStr = obj.error.message;
                else if (typeof obj?.error === 'string' && obj.error)
                    errorStr = obj.error;
            } catch {
                /* not JSON */
            }
        }
    }

    // Extract input document IDs from the persisted context JSON.
    const ctxDocIds = task.context?.documentIds;
    const inputDocumentIds =
        Array.isArray(ctxDocIds) && ctxDocIds.length > 0
            ? (ctxDocIds as string[])
            : undefined;

    return {
        id: task.id,
        agentTaskId: task.id,
        prompt: task.prompt,
        response: rawOutput ? extractOutputText(rawOutput) : null,
        citations: task.citations ?? [],
        createdAt: task.createdAt,
        interrupted: task.status === 'INTERRUPTED',
        outputDocument: task.outputDocument ?? null,
        inputDocumentIds,
        error: errorStr,
    };
}

// ─── Aggregated source type ─────────────────────────────────────────────────

export interface AggregatedSource {
    number: number;
    documentId: string;
    documentName: string | null;
    sourceUrl: string | null;
    citations: Citation[];
}

// ─── Hook options ───────────────────────────────────────────────────────────

interface UseChatConversationOptions {
    /** Conversation ID to load (from URL param or context). */
    initialConversationId?: string | null;
    /** Override the page context instead of reading from ChatPanelContext. */
    pageContextOverride?: PageChatContext;
}

// ─── Hook ───────────────────────────────────────────────────────────────────

export function useChatConversation(options?: UseChatConversationOptions) {
    const { getToken } = useAuth();
    const { user: dbUser } = useDbUser();
    const {
        pageContext: ctxPageContext,
        contextEnabled,
        openChat,
        activeConversationId,
    } = useChatPanel();
    const { triggerRefresh } = useSidebarRefresh();

    const rawPageContext = options?.pageContextOverride ?? ctxPageContext;
    // When context is disabled, treat as general (no IDs sent to backend).
    const pageContext: PageChatContext = contextEnabled
        ? rawPageContext
        : { type: 'general' };

    // Determine which conversation ID to track — prefer explicit option,
    // then fall back to the ChatPanelContext's active conversation.
    const targetConversationId =
        options?.initialConversationId ?? activeConversationId;

    const [conversationId, setConversationId] = useState<string | null>(null);
    const [conversationTitle, setConversationTitle] = useState<string | null>(
        null,
    );
    const [turns, setTurns] = useState<Turn[]>([]);
    const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
    const [input, setInput] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isLoadingConversation, setIsLoadingConversation] = useState(false);
    const [attachedDocuments, setAttachedDocuments] = useState<
        AttachedDocument[]
    >([]);

    const userInitial = dbUser?.firstName?.charAt(0).toUpperCase() || 'U';
    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    // SSE snapshot ref — stores tool/reasoning data keyed by agentTaskId
    // so refreshActiveConversation can always find it, regardless of
    // whether React has flushed the preceding setTurns yet.
    const sseSnapshotsRef = useRef<
        Map<
            string,
            Pick<Turn, 'toolUses' | 'reasoningText' | 'thinkingDuration'>
        >
    >(new Map());

    // Auto-resize textarea
    useEffect(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
        }
    }, [input]);

    // Reset to empty state when the target conversation is cleared (new chat).
    useEffect(() => {
        if (!targetConversationId && conversationId) {
            setTurns([]);
            setConversationId(null);
            setConversationTitle(null);
            setActiveTaskId(null);
            setInput('');
        }
    }, [targetConversationId, conversationId]);

    // Load an existing conversation when the target conversation changes.
    useEffect(() => {
        if (!targetConversationId) return;
        if (conversationId === targetConversationId) return;

        let cancelled = false;
        const load = async () => {
            setIsLoadingConversation(true);
            try {
                const token = await getToken();
                if (!token || cancelled) return;
                const response = await chatApi.getConversation(
                    token,
                    targetConversationId,
                );
                if (cancelled || !response.data) return;

                const loaded = response.data.agentTasks.map(turnFromAgentTask);
                setConversationId(response.data.id);
                setConversationTitle(response.data.title ?? null);
                setTurns(loaded);

                // Enrich completed turns with reasoning chain data
                // from persisted events (non-blocking background fetch).
                // NOTE: We intentionally don't gate on `cancelled` here.
                // The setTurns updater matches by agentTaskId, so enrichment
                // from a stale load naturally no-ops against a different
                // conversation's turns. Gating on `cancelled` was wrong
                // because setConversationId() above triggers the effect
                // cleanup (setting cancelled=true) before this resolves.
                enrichTurnsWithEvents(loaded, getToken).then((enriched) => {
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
    }, [targetConversationId, conversationId, getToken]);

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
                    // Seed from SSE snapshots ref first — these are
                    // written synchronously in onDone and are always
                    // available even if React hasn't flushed the
                    // preceding setTurns yet.
                    for (const [id, snap] of sseSnapshotsRef.current) {
                        enrichedMap.set(id, snap);
                    }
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

    // Stream the active agent task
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
            // Persist the snapshot in a ref so refreshActiveConversation
            // can always find it, even if React hasn't flushed the
            // setTurns below yet.
            if (activeTaskId) {
                sseSnapshotsRef.current.set(activeTaskId, {
                    toolUses: snapshot.toolUses,
                    reasoningText: snapshot.reasoningText,
                    thinkingDuration: snapshot.thinkingDuration,
                });
            }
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
            refreshActiveConversation().catch(() => {});
            setActiveTaskId(null);
        },
        onError: (err) => {
            // Preserve any partial streamed text alongside the error.
            setTurns((prev) =>
                prev.map((t) =>
                    t.agentTaskId === activeTaskId
                        ? {
                              ...t,
                              error: err,
                              response: streamedText || t.response,
                          }
                        : t,
                ),
            );
            setActiveTaskId(null);
            toast.error(err || 'Agent task failed');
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

    // Polling fallback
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
                    // Try to extract a meaningful error from the
                    // response output (the agent may have produced a
                    // partial answer or error description).
                    let failError = 'Something went wrong';
                    let failResponse: string | null = null;
                    if (task.response?.output) {
                        const parsed = extractOutputText(task.response.output);
                        if (parsed) failResponse = parsed;
                        // If the raw output is JSON with an error field, use that.
                        try {
                            const obj = JSON.parse(task.response.output);
                            if (obj?.error?.message) {
                                failError = obj.error.message;
                            } else if (
                                typeof obj?.error === 'string' &&
                                obj.error
                            ) {
                                failError = obj.error;
                            }
                        } catch {
                            /* not JSON */
                        }
                    }
                    setTurns((prev) =>
                        prev.map((t) =>
                            t.agentTaskId === activeTaskId
                                ? {
                                      ...t,
                                      error: failError,
                                      response: failResponse || t.response,
                                  }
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

    // Track whether the user is near the bottom of the scroll area.
    // We only auto-scroll when they haven't deliberately scrolled up.
    const isNearBottomRef = useRef(true);

    useEffect(() => {
        if (!scrollRef.current) return;
        const viewport = scrollRef.current.querySelector(
            '[data-slot="scroll-area-viewport"]',
        ) as HTMLElement | null;
        if (!viewport) return;

        const handleScroll = () => {
            const threshold = 80; // px from bottom
            const distanceFromBottom =
                viewport.scrollHeight -
                viewport.scrollTop -
                viewport.clientHeight;
            isNearBottomRef.current = distanceFromBottom <= threshold;
        };

        viewport.addEventListener('scroll', handleScroll, { passive: true });
        return () => viewport.removeEventListener('scroll', handleScroll);
    }, []);

    // Auto-scroll to bottom when content changes, but only if user is near bottom
    useEffect(() => {
        if (!isNearBottomRef.current) return;
        if (scrollRef.current) {
            const viewport = scrollRef.current.querySelector(
                '[data-slot="scroll-area-viewport"]',
            );
            if (viewport) {
                viewport.scrollTop = viewport.scrollHeight;
            }
        }
    }, [turns, streamedText, reasoningText, toolUses.length]);

    // ── Actions ───────────────────────────────────────────────────────────

    const handleStop = useCallback(async () => {
        if (!activeTaskId) return;
        try {
            const token = await getToken();
            if (!token) return;
            await agentTaskApi.interruptTask(token, activeTaskId);
        } catch (err) {
            const msg = getErrorMessage(err, 'Failed to stop task');
            toast.error(msg);
        }
    }, [activeTaskId, getToken]);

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
                const msg = getErrorMessage(err, 'Failed to continue');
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

        // Snapshot attached docs and clear them immediately
        const docsToSend = [...attachedDocuments];
        if (docsToSend.length > 0) setAttachedDocuments([]);

        // Optimistic Turn
        const localId = `local-${Date.now()}`;
        const optimisticTurn: Turn = {
            id: localId,
            agentTaskId: null,
            prompt,
            response: null,
            citations: [],
            createdAt: new Date().toISOString(),
            inputDocumentIds:
                docsToSend.length > 0 ? docsToSend.map((d) => d.id) : undefined,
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
            if (docsToSend.length > 0)
                context.documentIds = docsToSend.map((d) => d.id);

            if (!conversationId) {
                const response = await chatApi.createConversation(token, {
                    message: prompt,
                    context,
                });
                if (!response.data) throw new Error('No response data');

                const { conversation, agentTask } = response.data;
                setConversationId(conversation.id);
                openChat(conversation.id);
                setConversationTitle(conversation.title ?? null);
                setTurns((prev) =>
                    prev.map((t) =>
                        t.id === localId ? turnFromAgentTask(agentTask) : t,
                    ),
                );
                setActiveTaskId(agentTask.id);
                triggerRefresh();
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
            const errMsg = getErrorMessage(err, 'Failed to send message');
            toast.error(errMsg);
            setTurns((prev) => prev.filter((t) => t.id !== localId));
            setInput(prompt);
            // Restore attached docs on failure
            if (docsToSend.length > 0) setAttachedDocuments(docsToSend);
        } finally {
            setIsSubmitting(false);
        }
    }, [
        input,
        isSubmitting,
        activeTaskId,
        attachedDocuments,
        conversationId,
        pageContext,
        getToken,
        triggerRefresh,
    ]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const handleNewChat = useCallback(() => {
        setTurns([]);
        setConversationId(null);
        setConversationTitle(null);
        setActiveTaskId(null);
        setInput('');
        setAttachedDocuments([]);
        openChat();
    }, [openChat]);

    const handleAttachDocument = useCallback((doc: AttachedDocument) => {
        setAttachedDocuments((prev) => {
            if (prev.some((d) => d.id === doc.id)) return prev;
            return [...prev, doc];
        });
    }, []);

    const handleRemoveDocument = useCallback((documentId: string) => {
        setAttachedDocuments((prev) => prev.filter((d) => d.id !== documentId));
    }, []);

    const handleDeleteConversation = useCallback(async () => {
        if (!conversationId) return;
        try {
            const token = await getToken();
            if (!token) return;
            await chatApi.deleteConversation(token, conversationId);
            toast.success('Conversation deleted');
            setTurns([]);
            setConversationId(null);
            setConversationTitle(null);
            setActiveTaskId(null);
            setInput('');
            openChat();
        } catch {
            toast.error('Failed to delete conversation');
        }
    }, [conversationId, getToken, openChat]);

    // ── Computed display values ───────────────────────────────────────────

    const questionsCount = turns.length;

    const sourcesCount = useMemo(() => {
        const ids = new Set<string>();
        for (const t of turns) {
            for (const c of t.citations) {
                const key =
                    c.documentId ??
                    c.sourceUrl ??
                    (/^https?:\/\//i.test(c.chunkId) ? c.chunkId : null);
                if (key) ids.add(key);
            }
        }
        return ids.size;
    }, [turns]);

    const aggregatedSources = useMemo<AggregatedSource[]>(() => {
        const docMap = new Map<
            string,
            {
                documentName: string | null;
                sourceUrl: string | null;
                citations: Citation[];
            }
        >();

        for (const turn of turns) {
            for (const c of turn.citations) {
                // Group key: documentId for document citations, or
                // sourceUrl / chunkId URL for URL-only citations.
                const citationUrl =
                    c.sourceUrl ??
                    (/^https?:\/\//i.test(c.chunkId) ? c.chunkId : null);
                const key = c.documentId ?? citationUrl;
                if (!key) continue;

                const existing = docMap.get(key);
                if (existing) {
                    existing.citations.push(c);
                    if (!existing.sourceUrl && citationUrl) {
                        existing.sourceUrl = citationUrl;
                    }
                } else {
                    docMap.set(key, {
                        documentName: c.documentName,
                        sourceUrl: citationUrl,
                        citations: [c],
                    });
                }
            }
        }

        return Array.from(docMap.entries()).map(
            ([documentId, { documentName, sourceUrl, citations }], idx) => ({
                number: idx + 1,
                documentId,
                documentName,
                sourceUrl,
                citations,
            }),
        );
    }, [turns]);

    // Always derive scope tags from the raw (ungated) page context so the
    // pill remains visible even when context is toggled off.
    const scopeTags = useMemo<ScopeTag[]>(() => {
        if (rawPageContext.type === 'general' || !rawPageContext.label)
            return [];
        return [
            {
                id: 'context',
                label: rawPageContext.label,
                icon: rawPageContext.label.charAt(0).toUpperCase(),
                iconColor: '#b22424',
            },
        ];
    }, [rawPageContext]);

    const inputPlaceholder = conversationTitle
        ? `Ask a follow-up about ${conversationTitle}...`
        : pageContext.label
          ? `Ask about ${pageContext.label}...`
          : 'How can I help you today?';

    return {
        // State
        conversationId,
        conversationTitle,
        turns,
        activeTaskId,
        input,
        setInput,
        isSubmitting,
        isLoadingConversation,
        attachedDocuments,

        // SSE state
        streamedText,
        reasoningText,
        isThinking,
        isStreaming,
        isInterrupted,
        error,
        toolUses,
        pendingHil,
        thinkingStartedAt,
        reasoningComplete,
        thinkingDuration,

        // Computed
        questionsCount,
        sourcesCount,
        aggregatedSources,
        scopeTags,
        inputPlaceholder,
        userInitial,
        pageContext,

        // Actions
        handleSend,
        handleStop,
        handleContinueFromInterrupted,
        handleHilSubmit,
        handleNewChat,
        handleDeleteConversation,
        handleKeyDown,
        handleAttachDocument,
        handleRemoveDocument,

        // Refs
        scrollRef,
        textareaRef,
    };
}
