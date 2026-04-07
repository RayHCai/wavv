'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import {
    MessageSquare,
    X,
    Send,
    Globe,
    Bot,
    Loader2,
    Maximize2,
    MapPin,
    SquarePen,
    Trash2,
    ThumbsUp,
    ThumbsDown,
    Paperclip,
    Building2,
} from 'lucide-react';
import { toast } from 'sonner';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    chatApi,
    type ChatConversation,
    type ChatMessage,
    type ChatMessageFeedback,
} from '@/lib/api';
import { useChatPanel } from '@/contexts/ChatPanelContext';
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

interface MessageEntry {
    id: string;
    message: string;
    response: string | null;
    feedback?: ChatMessageFeedback;
    createdAt: string;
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
                        className="fixed bottom-5 right-5 z-50 h-11 w-11 rounded-xl transition-all duration-200 bg-[var(--accent)] text-white shadow-[0_2px_16px_rgba(90,127,154,0.2)] hover:bg-accent-light hover:shadow-[0_4px_20px_rgba(90,127,154,0.3)] hover:scale-105"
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
 * Chat panel content. Renders the chat UI filling its parent container.
 * On desktop, the parent is a ResizablePanel. On mobile, the parent is a
 * full-screen overlay wrapper.
 */
export function GlobalChatPanel() {
    const router = useRouter();
    const { getToken } = useAuth();
    const {
        isOpen,
        closeChat,
        pageContext,
        activeConversationId,
        startNewChat,
    } = useChatPanel();

    const [messages, setMessages] = useState<MessageEntry[]>([]);
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [conversationContext, setConversationContext] = useState<{
        type: string;
        label?: string;
    } | null>(null);
    const [input, setInput] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [isPending, setIsPending] = useState(false);
    const [isLoadingConversation, setIsLoadingConversation] = useState(false);
    const [externalSearch, setExternalSearch] = useState(false);
    const [firmKnowledge, setFirmKnowledge] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const cancelPollRef = useRef<(() => void) | null>(null);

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
    }, [messages]);

    // Cleanup polling when panel closes
    useEffect(() => {
        if (!isOpen) {
            cancelPollRef.current?.();
        }
    }, [isOpen]);

    // Load conversation when activeConversationId changes
    useEffect(() => {
        if (!activeConversationId) return;
        if (conversationId === activeConversationId) return;

        let cancelled = false;

        const loadConversation = async () => {
            setIsLoadingConversation(true);
            try {
                const token = await getToken();
                if (!token || cancelled) return;

                const response = await chatApi.getChat(
                    token,
                    activeConversationId,
                );
                if (cancelled) return;

                if (response.data) {
                    setConversationId(activeConversationId);
                    setMessages(
                        response.data.messages.map((m: ChatMessage) => ({
                            id: m.id,
                            message: m.message,
                            response: m.response,
                            feedback: m.feedback,
                            createdAt: m.createdAt,
                        })),
                    );
                    // Derive context from loaded conversation
                    if (response.data.taskId) {
                        setConversationContext({ type: 'task' });
                    } else if (response.data.projectId) {
                        setConversationContext({ type: 'project' });
                    } else if (response.data.workspaceId) {
                        setConversationContext({ type: 'workspace' });
                    } else {
                        setConversationContext(null);
                    }
                }
            } catch {
                toast.error('Failed to load conversation');
            } finally {
                if (!cancelled) {
                    setIsLoadingConversation(false);
                }
            }
        };

        loadConversation();
        return () => {
            cancelled = true;
        };
    }, [activeConversationId, conversationId, getToken]);

    const handleSend = useCallback(async () => {
        if (!input.trim() || isSending || isPending) return;
        const text = input.trim();
        setInput('');

        try {
            setIsSending(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            if (!conversationId) {
                // Create new conversation with context
                const response = await chatApi.createChat(
                    token,
                    text,
                    externalSearch,
                    {
                        taskId: pageContext.taskId,
                        projectId: pageContext.projectId,
                        workspaceId: pageContext.workspaceId,
                    },
                );

                if (!response.data) {
                    toast.error('Failed to send message');
                    setInput(text);
                    return;
                }

                setConversationId(response.data.id);
                const entry: MessageEntry = {
                    id: response.data.id + '-msg',
                    message: text,
                    response: response.data.response,
                    createdAt: response.data.createdAt,
                };
                setMessages([entry]);

                if (!response.data.response) {
                    setIsPending(true);
                    const fullConv = await chatApi.getChat(
                        token,
                        response.data.id,
                    );
                    const lastMsg =
                        fullConv.data?.messages?.[
                            fullConv.data.messages.length - 1
                        ];
                    if (lastMsg) {
                        cancelPollRef.current = await chatApi.pollChatStatus(
                            token,
                            response.data.id,
                            lastMsg.id,
                            (updatedConv: ChatConversation) => {
                                setMessages(
                                    updatedConv.messages.map(
                                        (m: ChatMessage) => ({
                                            id: m.id,
                                            message: m.message,
                                            response: m.response,
                                            createdAt: m.createdAt,
                                        }),
                                    ),
                                );
                                setIsPending(false);
                            },
                            {
                                interval: 1000,
                                maxAttempts: 120,
                                onError: () => {
                                    toast.error('Failed to receive response');
                                    setIsPending(false);
                                },
                            },
                        );
                    }
                }
            } else {
                // Add message to existing conversation
                const optimisticEntry: MessageEntry = {
                    id: `opt-${Date.now()}`,
                    message: text,
                    response: null,
                    createdAt: new Date().toISOString(),
                };
                setMessages((prev) => [...prev, optimisticEntry]);

                const sendResp = await chatApi.sendMessage(
                    token,
                    conversationId,
                    text,
                    externalSearch,
                );

                if (!sendResp.data) {
                    toast.error('Failed to send message');
                    setMessages((prev) =>
                        prev.filter((m) => m.id !== optimisticEntry.id),
                    );
                    setInput(text);
                    return;
                }

                // Replace optimistic with real
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === optimisticEntry.id
                            ? {
                                  id: sendResp.data!.id,
                                  message: sendResp.data!.message,
                                  response: sendResp.data!.response,
                                  createdAt: sendResp.data!.createdAt,
                              }
                            : m,
                    ),
                );

                setIsPending(true);
                cancelPollRef.current?.();
                cancelPollRef.current = await chatApi.pollChatStatus(
                    token,
                    conversationId,
                    sendResp.data.id,
                    (updatedConv: ChatConversation) => {
                        setMessages(
                            updatedConv.messages.map((m: ChatMessage) => ({
                                id: m.id,
                                message: m.message,
                                response: m.response,
                                createdAt: m.createdAt,
                            })),
                        );
                        setIsPending(false);
                    },
                    {
                        interval: 1000,
                        maxAttempts: 120,
                        onError: () => {
                            toast.error('Failed to receive response');
                            setIsPending(false);
                        },
                    },
                );
            }
        } catch {
            toast.error('Failed to send message');
            setInput(text);
        } finally {
            setIsSending(false);
        }
    }, [
        input,
        isSending,
        isPending,
        conversationId,
        externalSearch,
        pageContext,
        getToken,
    ]);

    const handleFeedback = useCallback(
        async (messageId: string, feedback: 'POSITIVE' | 'NEGATIVE') => {
            const msg = messages.find((m) => m.id === messageId);
            if (!msg) return;

            const newFeedback: ChatMessageFeedback =
                msg.feedback === feedback ? null : feedback;

            // Optimistic update
            setMessages((prev) =>
                prev.map((m) =>
                    m.id === messageId ? { ...m, feedback: newFeedback } : m,
                ),
            );

            try {
                const token = await getToken();
                if (!token) return;
                await chatApi.updateMessageFeedback(
                    token,
                    messageId,
                    newFeedback,
                );
            } catch {
                // Revert
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === messageId
                            ? { ...m, feedback: msg.feedback }
                            : m,
                    ),
                );
                toast.error('Failed to save feedback');
            }
        },
        [messages, getToken],
    );

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const handleOpenFull = () => {
        if (conversationId) {
            router.push(`/chats/${conversationId}`);
            closeChat();
        } else {
            router.push('/chats/new');
            closeChat();
        }
    };

    const handleNewChat = () => {
        cancelPollRef.current?.();
        setMessages([]);
        setConversationId(null);
        setConversationContext(null);
        setIsPending(false);
        setInput('');
        startNewChat();
    };

    const handleDeleteChat = async () => {
        if (!conversationId) return;
        try {
            const token = await getToken();
            if (!token) return;
            await chatApi.deleteChat(token, conversationId);
            toast.success('Chat deleted');
            handleNewChat();
        } catch {
            toast.error('Failed to delete chat');
        }
    };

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
                            <div className="flex items-center gap-0.5">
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
                                            onClick={handleDeleteChat}
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        <p>Delete chat</p>
                                    </TooltipContent>
                                </Tooltip>
                            </div>
                        </TooltipProvider>
                    )}
                    <TooltipProvider delayDuration={300}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-dashboard-text-muted hover:text-dashboard-text-body hover:bg-accent-hover"
                                    onClick={handleOpenFull}
                                >
                                    <Maximize2 className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>Open full chat</p>
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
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

            {/* Context badge — show for new chats (from page) or loaded conversations */}
            {((!conversationId && pageContext.type !== 'general') ||
                conversationContext) && (
                <div className="px-4.5 py-1.5 border-b border-dashboard-border-light bg-accent-subtle/50 shrink-0">
                    <Badge
                        variant="outline"
                        className="font-sans text-[9px] font-medium gap-1 text-(--accent) bg-transparent border-transparent px-0 py-0 h-auto"
                    >
                        <MapPin className="h-2.5 w-2.5" />
                        {conversationContext
                            ? contextLabel(conversationContext.type)
                            : contextLabel(pageContext.type)}
                        {!conversationContext &&
                            pageContext.label &&
                            `: ${pageContext.label}`}
                    </Badge>
                </div>
            )}

            {/* Empty state — centered layout with input pulled up */}
            {!isLoadingConversation && messages.length === 0 ? (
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
                    {/* Input inline in empty state */}
                    <div className="w-full max-w-sm">
                        <div className="bg-accent-subtle/50 border border-dashboard-border rounded-lg px-2 py-0.5 focus-within:border-(--accent) transition-colors">
                            <div className="flex items-end gap-1.5">
                                <textarea
                                    ref={textareaRef}
                                    value={input}
                                    onChange={(e) => setInput(e.target.value)}
                                    onKeyDown={handleKeyDown}
                                    placeholder="Ask me anything..."
                                    disabled={isSending || isPending}
                                    rows={1}
                                    className="flex-1 min-h-6 max-h-24 resize-none bg-transparent border-0 font-sans text-[12px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:ring-0 overflow-y-auto py-1"
                                />
                                <Button
                                    onClick={handleSend}
                                    size="icon"
                                    disabled={
                                        !input.trim() || isSending || isPending
                                    }
                                    className="shrink-0 h-6 w-6 rounded-full bg-(--accent) text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                                >
                                    {isSending ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                        <Send className="h-3 w-3" />
                                    )}
                                </Button>
                            </div>
                            {/* Action buttons */}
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
                                    onClick={() =>
                                        fileInputRef.current?.click()
                                    }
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
                                    onClick={() =>
                                        setFirmKnowledge(!firmKnowledge)
                                    }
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
                                    onClick={() =>
                                        setExternalSearch(!externalSearch)
                                    }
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
                    </div>
                </div>
            ) : (
                /* Messages */
                <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
                    <div className="p-4.5 space-y-3">
                        {isLoadingConversation ? (
                            <div className="flex flex-col items-center justify-center py-12">
                                <Loader2 className="h-5 w-5 animate-spin text-dashboard-text-muted" />
                                <p className="font-sans text-[11px] text-dashboard-text-muted mt-2">
                                    Loading conversation...
                                </p>
                            </div>
                        ) : (
                            messages.map((msg) => (
                                <div key={msg.id} className="space-y-2">
                                    {/* User message */}
                                    <div className="flex justify-end">
                                        <div className="max-w-[80%] px-3 py-2 rounded-xl rounded-br-sm bg-[var(--accent)] text-white font-sans text-[12px] leading-relaxed">
                                            {msg.message}
                                        </div>
                                    </div>

                                    {/* Assistant response */}
                                    {msg.response !== null ? (
                                        <div className="space-y-1">
                                            <div className="flex gap-2.5">
                                                <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 mt-0.5">
                                                    <Bot className="h-3 w-3 text-(--accent)" />
                                                </div>
                                                <div className="prose prose-sm dark:prose-invert max-w-none font-sans text-[12px] leading-relaxed text-dashboard-text-body [&_p]:mb-1.5 [&_p:last-child]:mb-0 [&_ul]:my-1 [&_li]:my-0 prose-code:text-[11px] prose-code:bg-accent-subtle prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:text-(--accent) prose-a:text-(--accent) prose-strong:text-dashboard-text-primary">
                                                    <ReactMarkdown
                                                        remarkPlugins={[
                                                            remarkGfm,
                                                        ]}
                                                    >
                                                        {msg.response}
                                                    </ReactMarkdown>
                                                </div>
                                            </div>
                                            {!msg.id.startsWith('opt-') && (
                                                <div className="flex items-center gap-0.5 ml-7.5">
                                                    <button
                                                        onClick={() =>
                                                            handleFeedback(
                                                                msg.id,
                                                                'POSITIVE',
                                                            )
                                                        }
                                                        className={cn(
                                                            'h-5 w-5 rounded flex items-center justify-center transition-all cursor-pointer',
                                                            msg.feedback ===
                                                                'POSITIVE'
                                                                ? 'text-dashboard-text-primary bg-accent-subtle'
                                                                : 'text-dashboard-text-muted hover:text-dashboard-text-body hover:bg-accent-subtle/50',
                                                        )}
                                                        title={
                                                            msg.feedback ===
                                                            'POSITIVE'
                                                                ? 'Remove rating'
                                                                : 'Good response'
                                                        }
                                                    >
                                                        <ThumbsUp className="h-2.5 w-2.5" />
                                                    </button>
                                                    <button
                                                        onClick={() =>
                                                            handleFeedback(
                                                                msg.id,
                                                                'NEGATIVE',
                                                            )
                                                        }
                                                        className={cn(
                                                            'h-5 w-5 rounded flex items-center justify-center transition-all cursor-pointer',
                                                            msg.feedback ===
                                                                'NEGATIVE'
                                                                ? 'text-dashboard-text-primary bg-accent-subtle'
                                                                : 'text-dashboard-text-muted hover:text-dashboard-text-body hover:bg-accent-subtle/50',
                                                        )}
                                                        title={
                                                            msg.feedback ===
                                                            'NEGATIVE'
                                                                ? 'Remove rating'
                                                                : 'Bad response'
                                                        }
                                                    >
                                                        <ThumbsDown className="h-2.5 w-2.5" />
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    ) : isPending ? (
                                        <div className="flex gap-2.5 items-center">
                                            <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0">
                                                <Bot className="h-3 w-3 text-(--accent)" />
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                <Loader2 className="h-3 w-3 animate-spin text-(--accent)" />
                                                <span className="font-sans text-[11px] text-dashboard-text-muted">
                                                    Thinking...
                                                </span>
                                            </div>
                                        </div>
                                    ) : null}
                                </div>
                            ))
                        )}
                    </div>
                </ScrollArea>
            )}

            {/* Input area — only when conversation has messages */}
            {(messages.length > 0 || isLoadingConversation) && (
                <div className="px-3 py-1.5 shrink-0 bg-white border-t border-dashboard-border">
                    <div className="bg-accent-subtle/50 border border-dashboard-border rounded-lg px-2 py-0.5 focus-within:border-(--accent) transition-colors">
                        <div className="flex items-end gap-1.5">
                            <textarea
                                ref={textareaRef}
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                onKeyDown={handleKeyDown}
                                placeholder="Ask me anything..."
                                disabled={isSending || isPending}
                                rows={1}
                                className="flex-1 min-h-6 max-h-24 resize-none bg-transparent border-0 font-sans text-[12px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:ring-0 overflow-y-auto py-1"
                            />
                            <Button
                                onClick={handleSend}
                                size="icon"
                                disabled={
                                    !input.trim() || isSending || isPending
                                }
                                className="shrink-0 h-6 w-6 rounded-full bg-(--accent) text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                            >
                                {isSending ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    <Send className="h-3 w-3" />
                                )}
                            </Button>
                        </div>
                        {/* Action buttons */}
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
                                onClick={() =>
                                    setExternalSearch(!externalSearch)
                                }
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
                </div>
            )}
        </div>
    );
}
