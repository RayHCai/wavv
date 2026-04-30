'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { toast } from 'sonner';
import { chatApi, type ChatTurnContext } from '@/lib/api';
import { type PageChatContext } from '@/contexts/ChatPanelContext';
import { getErrorMessage } from '@/lib/errorUtils';
import { turnFromAgentTask } from '@/hooks/useChatConversation';
import { type Turn } from '@/components/chat/ChatTurn';
import { type AttachedDocument } from '@/components/documents/DocumentAttachment';

// ─── Hook options ───────────────────────────────────────────────────────────

export interface UseChatSubmitOptions {
    /** Current conversation ID (null for a new conversation). */
    conversationId: string | null;
    /** Whether an agent task is currently active (blocks new submissions). */
    activeTaskId: string | null;
    /** Page context for scoping agent tasks. */
    pageContext: PageChatContext;
    /** Callback when a new conversation is created (sets conversationId). */
    onConversationCreated: (id: string, title: string | null) => void;
    /** Callback to append/replace an optimistic turn with the real turn. */
    onTurnCreated: (localId: string, turn: Turn) => void;
    /** Callback to add a new turn to the list. */
    onTurnAppended: (turn: Turn) => void;
    /** Callback to remove a failed optimistic turn. */
    onTurnRemoved: (localId: string) => void;
    /** Callback when a new agent task starts streaming. */
    onActiveTaskChanged: (taskId: string) => void;
    /** Callback to open the chat (optionally with a conversation ID). */
    openChat: (conversationId?: string) => void;
    /** Trigger sidebar refresh after creating a new conversation. */
    triggerRefresh: () => void;
}

// ─── Hook return type ───────────────────────────────────────────────────────

export interface UseChatSubmitReturn {
    input: string;
    setInput: React.Dispatch<React.SetStateAction<string>>;
    isSubmitting: boolean;
    attachedDocuments: AttachedDocument[];
    setAttachedDocuments: React.Dispatch<
        React.SetStateAction<AttachedDocument[]>
    >;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    handleSend: () => Promise<void>;
    handleKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
    handleAttachDocument: (doc: AttachedDocument) => void;
    handleRemoveDocument: (documentId: string) => void;
}

// ─── Hook ───────────────────────────────────────────────────────────────────

export function useChatSubmit({
    conversationId,
    activeTaskId,
    pageContext,
    onConversationCreated,
    onTurnCreated,
    onTurnAppended,
    onTurnRemoved,
    onActiveTaskChanged,
    openChat,
    triggerRefresh,
}: UseChatSubmitOptions): UseChatSubmitReturn {
    const { getToken } = useAuth();

    const [input, setInput] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [attachedDocuments, setAttachedDocuments] = useState<
        AttachedDocument[]
    >([]);

    const textareaRef = useRef<HTMLTextAreaElement>(null);

    // Auto-resize textarea
    useEffect(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
        }
    }, [input]);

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
        onTurnAppended(optimisticTurn);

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
                onConversationCreated(
                    conversation.id,
                    conversation.title ?? null,
                );
                openChat(conversation.id);
                onTurnCreated(localId, turnFromAgentTask(agentTask));
                onActiveTaskChanged(agentTask.id);
                triggerRefresh();
            } else {
                const response = await chatApi.sendMessage(
                    token,
                    conversationId,
                    { message: prompt, context },
                );
                if (!response.data) throw new Error('No response data');

                const { agentTask } = response.data;
                onTurnCreated(localId, turnFromAgentTask(agentTask));
                onActiveTaskChanged(agentTask.id);
            }
        } catch (err) {
            const errMsg = getErrorMessage(err, 'Failed to send message');
            toast.error(errMsg);
            onTurnRemoved(localId);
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
        onConversationCreated,
        onTurnCreated,
        onTurnAppended,
        onTurnRemoved,
        onActiveTaskChanged,
        openChat,
        triggerRefresh,
    ]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const handleAttachDocument = useCallback((doc: AttachedDocument) => {
        setAttachedDocuments((prev) => {
            if (prev.some((d) => d.id === doc.id)) return prev;
            return [...prev, doc];
        });
    }, []);

    const handleRemoveDocument = useCallback((documentId: string) => {
        setAttachedDocuments((prev) => prev.filter((d) => d.id !== documentId));
    }, []);

    return {
        input,
        setInput,
        isSubmitting,
        attachedDocuments,
        setAttachedDocuments,
        textareaRef,
        handleSend,
        handleKeyDown,
        handleAttachDocument,
        handleRemoveDocument,
    };
}
