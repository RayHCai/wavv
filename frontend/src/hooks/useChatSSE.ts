'use client';

import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { chatApi } from '@/lib/api';

interface ChatStreamCitation {
    citationIndex: number;
    chunkId: string;
    documentId: string;
    documentName: string;
    pageNumber?: number;
    snippet?: string;
}

interface UseChatSSEOptions {
    conversationId: string;
    messageId: string;
    enabled: boolean;
    onDone?: (fullResponse: string) => void;
    onError?: (error: string) => void;
}

interface UseChatSSEReturn {
    streamedText: string;
    isThinking: boolean;
    isStreaming: boolean;
    isDone: boolean;
    citations: ChatStreamCitation[];
    error: string | null;
}

export function useChatSSE({
    conversationId,
    messageId,
    enabled,
    onDone,
    onError,
}: UseChatSSEOptions): UseChatSSEReturn {
    const { getToken } = useAuth();
    const [streamedText, setStreamedText] = useState('');
    const [isThinking, setIsThinking] = useState(false);
    const [isStreaming, setIsStreaming] = useState(false);
    const [isDone, setIsDone] = useState(false);
    const [citations, setCitations] = useState<ChatStreamCitation[]>([]);
    const [error, setError] = useState<string | null>(null);
    const cleanupRef = useRef<(() => void) | null>(null);
    const onDoneRef = useRef(onDone);
    const onErrorRef = useRef(onError);

    // Keep callback refs fresh without triggering reconnects
    onDoneRef.current = onDone;
    onErrorRef.current = onError;

    useEffect(() => {
        if (!enabled || !conversationId || !messageId) return;

        let mounted = true;

        const connect = async () => {
            try {
                const token = await getToken();
                if (!token || !mounted) return;

                setIsThinking(true);
                setIsStreaming(false);
                setIsDone(false);
                setStreamedText('');
                setCitations([]);
                setError(null);

                const cleanup = chatApi.connectMessageStream(
                    token,
                    conversationId,
                    messageId,
                    (event, data) => {
                        if (!mounted) return;

                        const payload = data as Record<string, unknown>;

                        switch (event) {
                            case 'connected':
                                break;
                            case 'thinking':
                                setIsThinking(true);
                                setIsStreaming(false);
                                break;
                            case 'content_delta':
                                setIsThinking(false);
                                setIsStreaming(true);
                                setStreamedText(
                                    (payload.accumulated as string) || '',
                                );
                                break;
                            case 'citations':
                                setCitations(
                                    (payload.citations as ChatStreamCitation[]) ||
                                        [],
                                );
                                break;
                            case 'done':
                                setIsThinking(false);
                                setIsStreaming(false);
                                setIsDone(true);
                                setStreamedText(
                                    (payload.fullResponse as string) || '',
                                );
                                if (payload.citations) {
                                    setCitations(
                                        payload.citations as ChatStreamCitation[],
                                    );
                                }
                                onDoneRef.current?.(
                                    (payload.fullResponse as string) || '',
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
                        setIsThinking(false);
                        setIsStreaming(false);
                        setError(err.message);
                        onErrorRef.current?.(err.message);
                    },
                    () => {
                        // Stream closed by server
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
    }, [conversationId, messageId, enabled, getToken]);

    return { streamedText, isThinking, isStreaming, isDone, citations, error };
}
