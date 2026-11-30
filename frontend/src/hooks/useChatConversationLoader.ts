'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { toast } from 'sonner';
import { chatApi } from '@/lib/api';
import { enrichTurnsWithEvents } from '@/lib/chat/reconstruct-events';
import { turnFromAgentTask } from '@/hooks/useChatConversation';
import { type Turn } from '@/components/chat/ChatTurn';

// ─── Hook options ───────────────────────────────────────────────────────────

export interface UseChatConversationLoaderOptions {
    /** The conversation ID to load (derived from URL param or context). */
    targetConversationId: string | null | undefined;
}

// ─── Hook return type ───────────────────────────────────────────────────────

export interface UseChatConversationLoaderReturn {
    conversationId: string | null;
    setConversationId: React.Dispatch<React.SetStateAction<string | null>>;
    conversationTitle: string | null;
    setConversationTitle: React.Dispatch<React.SetStateAction<string | null>>;
    turns: Turn[];
    setTurns: React.Dispatch<React.SetStateAction<Turn[]>>;
    activeTaskId: string | null;
    setActiveTaskId: React.Dispatch<React.SetStateAction<string | null>>;
    isLoadingConversation: boolean;
    /** Re-fetch the open conversation and merge server state into Turns.
     *  Preserves reasoning/tool data from SSE snapshots or event enrichment. */
    refreshActiveConversation: () => Promise<void>;
    /** Ref holding SSE snapshot data keyed by agentTaskId, so
     *  refreshActiveConversation can always find it regardless of
     *  whether React has flushed the preceding setTurns yet. */
    sseSnapshotsRef: React.MutableRefObject<
        Map<
            string,
            Pick<Turn, 'toolUses' | 'reasoningText' | 'thinkingDuration'>
        >
    >;
}

// ─── Hook ───────────────────────────────────────────────────────────────────

export function useChatConversationLoader({
    targetConversationId,
}: UseChatConversationLoaderOptions): UseChatConversationLoaderReturn {
    const { getToken } = useAuth();

    const [conversationId, setConversationId] = useState<string | null>(null);
    const [conversationTitle, setConversationTitle] = useState<string | null>(
        null,
    );
    const [turns, setTurns] = useState<Turn[]>([]);
    const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
    const [isLoadingConversation, setIsLoadingConversation] = useState(false);

    // SSE snapshot ref — stores tool/reasoning data keyed by agentTaskId
    // so refreshActiveConversation can always find it, regardless of
    // whether React has flushed the preceding setTurns yet.
    const sseSnapshotsRef = useRef<
        Map<
            string,
            Pick<Turn, 'toolUses' | 'reasoningText' | 'thinkingDuration'>
        >
    >(new Map());

    // Reset to empty state when the target conversation is cleared (new chat).
    useEffect(() => {
        if (!targetConversationId && conversationId) {
            setTurns([]);
            setConversationId(null);
            setConversationTitle(null);
            setActiveTaskId(null);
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

    return {
        conversationId,
        setConversationId,
        conversationTitle,
        setConversationTitle,
        turns,
        setTurns,
        activeTaskId,
        setActiveTaskId,
        isLoadingConversation,
        refreshActiveConversation,
        sseSnapshotsRef,
    };
}
