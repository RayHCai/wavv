'use client';

import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { agentTaskApi } from '@/lib/api';

interface UseAgentTaskSSEOptions {
    taskId: string;
    enabled: boolean;
    onDone?: (output: string) => void;
    onError?: (error: string) => void;
}

interface ThinkingStep {
    step: string;
    timestamp: string;
}

interface ToolUseEvent {
    tool: string;
    input: unknown;
    timestamp: string;
}

interface UseAgentTaskSSEReturn {
    streamedText: string;
    isThinking: boolean;
    isStreaming: boolean;
    isDone: boolean;
    thinkingSteps: ThinkingStep[];
    toolUses: ToolUseEvent[];
    error: string | null;
}

export function useAgentTaskSSE({
    taskId,
    enabled,
    onDone,
    onError,
}: UseAgentTaskSSEOptions): UseAgentTaskSSEReturn {
    const { getToken } = useAuth();
    const [streamedText, setStreamedText] = useState('');
    const [isThinking, setIsThinking] = useState(false);
    const [isStreaming, setIsStreaming] = useState(false);
    const [isDone, setIsDone] = useState(false);
    const [thinkingSteps, setThinkingSteps] = useState<ThinkingStep[]>([]);
    const [toolUses, setToolUses] = useState<ToolUseEvent[]>([]);
    const [error, setError] = useState<string | null>(null);
    const cleanupRef = useRef<(() => void) | null>(null);
    const onDoneRef = useRef(onDone);
    const onErrorRef = useRef(onError);

    onDoneRef.current = onDone;
    onErrorRef.current = onError;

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
                setStreamedText('');
                setThinkingSteps([]);
                setToolUses([]);
                setError(null);

                const cleanup = agentTaskApi.connectTaskStream(
                    token,
                    taskId,
                    (event, data) => {
                        if (!mounted) return;

                        const payload = data as Record<string, unknown>;

                        switch (event) {
                            case 'connected':
                                break;
                            case 'thinking':
                                setIsThinking(true);
                                setThinkingSteps((prev) => [
                                    ...prev,
                                    payload as unknown as ThinkingStep,
                                ]);
                                break;
                            case 'tool_use':
                                setToolUses((prev) => [
                                    ...prev,
                                    payload as unknown as ToolUseEvent,
                                ]);
                                break;
                            case 'content_delta':
                                setIsThinking(false);
                                setIsStreaming(true);
                                setStreamedText(
                                    (payload.accumulated as string) || '',
                                );
                                break;
                            case 'done':
                                setIsThinking(false);
                                setIsStreaming(false);
                                setIsDone(true);
                                setStreamedText(
                                    (payload.output as string) || '',
                                );
                                onDoneRef.current?.(
                                    (payload.output as string) || '',
                                );
                                break;
                            case 'error':
                                setIsThinking(false);
                                setIsStreaming(false);
                                setError(
                                    (payload.message as string) ||
                                        'Stream error',
                                );
                                onErrorRef.current?.(
                                    (payload.message as string) ||
                                        'Stream error',
                                );
                                break;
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

    return {
        streamedText,
        isThinking,
        isStreaming,
        isDone,
        thinkingSteps,
        toolUses,
        error,
    };
}
