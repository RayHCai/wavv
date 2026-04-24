'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { agentTaskApi, chatApi } from '@/lib/api';

/** Snapshot of accumulated SSE state passed to `onDone` so the caller
 *  can persist tool traces / reasoning on the Turn for post-stream display. */
export interface DoneSnapshot {
    toolUses: ToolUseEvent[];
    reasoningText: string;
    thinkingDuration: number;
}

interface UseAgentTaskSSEOptions {
    taskId: string;
    enabled: boolean;
    onDone?: (output: string, snapshot: DoneSnapshot) => void;
    onError?: (error: string) => void;
    /**
     * Fired when the task is marked INTERRUPTED server-side. UI can use
     * this to surface a "Continue" button that starts a new task with
     * ``previousTaskId = taskId``.
     */
    onInterrupted?: (reason: string | null) => void;
}

interface ThinkingStep {
    step: string;
    timestamp: string;
}

export interface ToolUseEvent {
    tool_use_id?: string;
    tool: string;
    /** Human-readable display name provided by the backend (primarily for MCP tools). */
    displayName?: string;
    input: unknown;
    timestamp: string;
    /** Filled in when the matching `tool_result` arrives. */
    result?: {
        content: string;
        is_error: boolean;
        truncated?: boolean;
    };
}

/**
 * Active Human-In-the-Loop request raised by the agent. The UI renders a
 * prompt and calls `respondToHil` to resume execution.
 */
export interface PendingHilRequest {
    request_id: string;
    question: string;
    /** Optional pre-defined choices. If absent, render a free-text reply. */
    options?: string[];
    metadata?: Record<string, unknown>;
    timestamp: string;
}

interface UseAgentTaskSSEReturn {
    streamedText: string;
    /** Extended thinking text (separate from the final user-facing answer). */
    reasoningText: string;
    isThinking: boolean;
    isStreaming: boolean;
    isDone: boolean;
    /** True when the task was terminated by an explicit user interrupt. */
    isInterrupted: boolean;
    /** Optional human-readable reason when `isInterrupted` is true. */
    interruptReason: string | null;
    thinkingSteps: ThinkingStep[];
    toolUses: ToolUseEvent[];
    pendingHil: PendingHilRequest | null;
    error: string | null;
    /**
     * Resolve the active HIL prompt. Server pushes `hil_response` back
     * through SSE which clears `pendingHil` for us.
     */
    respondToHil: (response: unknown) => Promise<void>;
    /** Timestamp (Date.now()) when thinking/reasoning started; null otherwise. */
    thinkingStartedAt: number | null;
    /** True once reasoning is done (tools or content have started). */
    reasoningComplete: boolean;
    /** Total seconds spent thinking/reasoning (captured when reasoning completes). */
    thinkingDuration: number;
}

export function useAgentTaskSSE({
    taskId,
    enabled,
    onDone,
    onError,
    onInterrupted,
}: UseAgentTaskSSEOptions): UseAgentTaskSSEReturn {
    const { getToken } = useAuth();
    const [streamedText, setStreamedText] = useState('');
    const [reasoningText, setReasoningText] = useState('');
    const [isThinking, setIsThinking] = useState(false);
    const [isStreaming, setIsStreaming] = useState(false);
    const [isDone, setIsDone] = useState(false);
    const [isInterrupted, setIsInterrupted] = useState(false);
    const [interruptReason, setInterruptReason] = useState<string | null>(null);
    const [thinkingSteps, setThinkingSteps] = useState<ThinkingStep[]>([]);
    const [toolUses, setToolUses] = useState<ToolUseEvent[]>([]);
    const [pendingHil, setPendingHil] = useState<PendingHilRequest | null>(
        null,
    );
    const [error, setError] = useState<string | null>(null);
    const [thinkingStartedAt, setThinkingStartedAt] = useState<number | null>(
        null,
    );
    const [reasoningComplete, setReasoningComplete] = useState(false);
    const [thinkingDuration, setThinkingDuration] = useState(0);
    const thinkingStartedAtRef = useRef<number | null>(null);
    // Refs mirroring accumulated state so the `done` handler can snapshot
    // them synchronously even when React batches the preceding state updates.
    const toolUsesRef = useRef<ToolUseEvent[]>([]);
    const reasoningTextRef = useRef('');
    const cleanupRef = useRef<(() => void) | null>(null);
    const onDoneRef = useRef(onDone);
    const onErrorRef = useRef(onError);
    const onInterruptedRef = useRef(onInterrupted);
    // Track the highest SSE `id:` (per-task sequence) we've seen so
    // reconnects can resume without gaps, plus a small dedupe cache
    // of eventIds to tolerate replay/live overlap.
    const lastEventSeqRef = useRef(0);
    const seenEventIdsRef = useRef<Set<string>>(new Set());

    onDoneRef.current = onDone;
    onErrorRef.current = onError;
    onInterruptedRef.current = onInterrupted;

    /** Mark thinking start and track it in the ref for duration calc. */
    const markThinkingStart = useCallback(() => {
        setThinkingStartedAt((prev) => {
            const ts = prev ?? Date.now();
            thinkingStartedAtRef.current = ts;
            return ts;
        });
    }, []);

    /** Clear thinking start and capture duration. */
    const finalizeThinking = useCallback(() => {
        const start = thinkingStartedAtRef.current;
        if (start) {
            setThinkingDuration(
                Math.max(1, Math.round((Date.now() - start) / 1000)),
            );
        }
        thinkingStartedAtRef.current = null;
        setThinkingStartedAt(null);
    }, []);

    useEffect(() => {
        if (!enabled || !taskId) return;

        let mounted = true;

        const connect = async () => {
            try {
                const token = await getToken();
                if (!token || !mounted) return;

                setIsThinking(true);
                setIsStreaming(false);
                setIsDone(false);
                setIsInterrupted(false);
                setInterruptReason(null);
                setStreamedText('');
                setReasoningText('');
                setThinkingSteps([]);
                setToolUses([]);
                setPendingHil(null);
                setError(null);
                setThinkingStartedAt(null);
                thinkingStartedAtRef.current = null;
                toolUsesRef.current = [];
                reasoningTextRef.current = '';
                setThinkingDuration(0);
                setReasoningComplete(false);
                lastEventSeqRef.current = 0;
                seenEventIdsRef.current = new Set();

                const cleanup = agentTaskApi.connectTaskStream(
                    token,
                    taskId,
                    (event, data, id) => {
                        if (!mounted) return;

                        const payload = data as Record<string, unknown>;

                        // Track the highest `id:` (per-task sequence)
                        // for resumable reconnects.
                        if (id) {
                            const seq = Number(id);
                            if (
                                Number.isFinite(seq) &&
                                seq > lastEventSeqRef.current
                            ) {
                                lastEventSeqRef.current = seq;
                            }
                        }

                        // Dedupe replay vs. live overlap by eventId.
                        const eventId = payload.eventId as string | undefined;
                        if (eventId) {
                            if (seenEventIdsRef.current.has(eventId)) return;
                            seenEventIdsRef.current.add(eventId);
                        }

                        switch (event) {
                            case 'connected':
                                break;
                            case 'thinking':
                                setIsThinking(true);
                                markThinkingStart();
                                setThinkingSteps((prev) => [
                                    ...prev,
                                    payload as unknown as ThinkingStep,
                                ]);
                                break;
                            case 'reasoning':
                                // Extended-thinking deltas — the model's
                                // private chain-of-thought, surfaced as a
                                // distinct stream so the UI can show it
                                // separately from the final answer.
                                setIsThinking(true);
                                markThinkingStart();
                                setReasoningText((prev) => {
                                    const next =
                                        prev + ((payload.text as string) || '');
                                    reasoningTextRef.current = next;
                                    return next;
                                });
                                break;
                            case 'tool_use':
                                finalizeThinking();
                                setReasoningComplete(true);
                                setToolUses((prev) => {
                                    const next = [
                                        ...prev,
                                        {
                                            tool_use_id: payload.tool_use_id as
                                                | string
                                                | undefined,
                                            // Agent sends `tool_name`; tolerate legacy `tool` too.
                                            tool:
                                                ((payload.tool_name ??
                                                    payload.tool) as string) ||
                                                '',
                                            displayName:
                                                (payload.display_name as
                                                    | string
                                                    | undefined) ?? undefined,
                                            input: payload.input,
                                            timestamp:
                                                (payload.timestamp as string) ||
                                                new Date().toISOString(),
                                        },
                                    ];
                                    toolUsesRef.current = next;
                                    return next;
                                });
                                break;
                            case 'tool_result':
                                // Match the result back to its tool_use by
                                // id. Falls back to the most recent unmatched
                                // entry when the agent omits the id.
                                setToolUses((prev) => {
                                    const id = payload.tool_use_id as
                                        | string
                                        | undefined;
                                    let matched = false;
                                    const next = prev.map((t) => {
                                        if (matched) return t;
                                        const isMatch = id
                                            ? t.tool_use_id === id
                                            : !t.result;
                                        if (!isMatch) return t;
                                        matched = true;
                                        return {
                                            ...t,
                                            result: {
                                                // Agent sends `content_preview`; tolerate `content` too.
                                                content:
                                                    ((payload.content_preview ??
                                                        payload.content) as string) ||
                                                    '',
                                                is_error: Boolean(
                                                    payload.is_error,
                                                ),
                                                truncated: Boolean(
                                                    payload.truncated,
                                                ),
                                            },
                                        };
                                    });
                                    toolUsesRef.current = next;
                                    return next;
                                });
                                break;
                            case 'content_delta':
                                // Server emits incremental text; append it.
                                // Some upstream paths still send `accumulated`
                                // (full text so far) — prefer it when present.
                                setIsThinking(false);
                                setIsStreaming(true);
                                finalizeThinking();
                                setReasoningComplete(true);
                                if (typeof payload.accumulated === 'string') {
                                    setStreamedText(
                                        payload.accumulated as string,
                                    );
                                } else {
                                    setStreamedText(
                                        (prev) =>
                                            prev +
                                            ((payload.text as string) || ''),
                                    );
                                }
                                break;
                            case 'hil_request': {
                                // Core-api hil-manager broadcasts camelCase
                                // `requestId`; fall back to `request_id` in
                                // case an agent-emitted path still uses the
                                // legacy snake_case shape.
                                const requestId =
                                    (payload.requestId as string) ||
                                    (payload.request_id as string) ||
                                    '';
                                setPendingHil({
                                    request_id: requestId,
                                    question: payload.question as string,
                                    options: payload.options as
                                        | string[]
                                        | undefined,
                                    metadata: payload.metadata as
                                        | Record<string, unknown>
                                        | undefined,
                                    timestamp:
                                        (payload.createdAt as string) ||
                                        (payload.timestamp as string) ||
                                        new Date().toISOString(),
                                });
                                break;
                            }
                            case 'hil_response': {
                                // Server confirms the user's reply was
                                // delivered to the agent — clear the prompt.
                                const responseRequestId =
                                    (payload.requestId as string) ||
                                    (payload.request_id as string) ||
                                    '';
                                setPendingHil((prev) => {
                                    if (!prev) return prev;
                                    if (
                                        responseRequestId &&
                                        responseRequestId !== prev.request_id
                                    ) {
                                        return prev;
                                    }
                                    return null;
                                });
                                break;
                            }
                            case 'done': {
                                setIsThinking(false);
                                setIsStreaming(false);
                                setIsDone(true);
                                setPendingHil(null);
                                finalizeThinking();
                                setReasoningComplete(true);
                                setStreamedText(
                                    (payload.output as string) || '',
                                );
                                // Capture thinking duration from ref
                                // (finalizeThinking already computed it).
                                const start = thinkingStartedAtRef.current;
                                const duration = start
                                    ? Math.max(
                                          1,
                                          Math.round(
                                              (Date.now() - start) / 1000,
                                          ),
                                      )
                                    : 0;
                                onDoneRef.current?.(
                                    (payload.output as string) || '',
                                    {
                                        toolUses: toolUsesRef.current,
                                        reasoningText: reasoningTextRef.current,
                                        thinkingDuration: duration,
                                    },
                                );
                                break;
                            }
                            case 'error':
                                setIsThinking(false);
                                setIsStreaming(false);
                                setPendingHil(null);
                                setError(
                                    (payload.message as string) ||
                                        'Stream error',
                                );
                                onErrorRef.current?.(
                                    (payload.message as string) ||
                                        'Stream error',
                                );
                                break;
                            case 'interrupted': {
                                // Task was stopped by an explicit user
                                // interrupt. Treat it as terminal and let
                                // the UI offer a "Continue" affordance.
                                const reason =
                                    (payload.reason as string | null) ?? null;
                                setIsThinking(false);
                                setIsStreaming(false);
                                setPendingHil(null);
                                setIsInterrupted(true);
                                setInterruptReason(reason);
                                onInterruptedRef.current?.(reason);
                                break;
                            }
                        }
                    },
                    (err) => {
                        if (!mounted) return;
                        setError(err.message);
                        onErrorRef.current?.(err.message);
                    },
                    () => {
                        if (!mounted) return;
                        setIsStreaming(false);
                    },
                );

                cleanupRef.current = cleanup;
            } catch (err) {
                if (!mounted) return;
                const msg =
                    err instanceof Error ? err.message : 'Connection failed';
                setError(msg);
                onErrorRef.current?.(msg);
            }
        };

        connect();

        return () => {
            mounted = false;
            cleanupRef.current?.();
            cleanupRef.current = null;
        };
    }, [taskId, enabled, getToken]);

    const respondToHil = useCallback(
        async (response: unknown) => {
            if (!pendingHil || !taskId) return;
            const token = await getToken();
            if (!token) throw new Error('Authentication required');
            await chatApi.respondToHilRequest(
                token,
                taskId,
                pendingHil.request_id,
                response,
            );
            // Optimistically clear — the matching `hil_response` SSE event
            // will arrive shortly and is a no-op in that case.
            setPendingHil(null);
        },
        [pendingHil, taskId, getToken],
    );

    return {
        streamedText,
        reasoningText,
        isThinking,
        isStreaming,
        isDone,
        isInterrupted,
        interruptReason,
        thinkingSteps,
        toolUses,
        pendingHil,
        error,
        respondToHil,
        thinkingStartedAt,
        reasoningComplete,
        thinkingDuration,
    };
}
