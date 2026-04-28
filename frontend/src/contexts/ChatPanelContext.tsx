'use client';

import {
    createContext,
    useContext,
    useState,
    useCallback,
    type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';

export type ChatContextType =
    | 'general'
    | 'workspace'
    | 'project'
    | 'task'
    | 'tax-library';

export interface PageChatContext {
    type: ChatContextType;
    /** IDs forwarded to the agent runtime via AgentTask.context jsonb */
    workspaceId?: string;
    projectId?: string;
    taskId?: string;
    /** Human-readable label shown in the chat panel header */
    label?: string;
}

interface ChatPanelState {
    /** Whether the side panel is open */
    isOpen: boolean;
    /** The smart context derived from the current page */
    pageContext: PageChatContext;
    /** Whether page context is included in chat messages */
    contextEnabled: boolean;
    /**
     * Conversation id to load when the panel opens. Set by the sidebar
     * (or anywhere else that wants to deep-link to a conversation). The
     * panel watches this and lazily fetches the full conversation.
     */
    activeConversationId: string | null;
    /** Open the panel, optionally with a specific conversation pre-selected. */
    openChat: (conversationId?: string) => void;
    /** Close the panel. Does not clear the active conversation id. */
    closeChat: () => void;
    /** Toggle open/close. */
    toggleChat: () => void;
    /** Set the page context (called by each page on mount). */
    setPageContext: (ctx: PageChatContext) => void;
    /** Toggle whether page context is pre-loaded into the chat. */
    toggleContextEnabled: () => void;
    /** Navigate to the full-page expanded chat view for a conversation. */
    navigateToExpanded: (conversationId: string) => void;
}

const ChatPanelCtx = createContext<ChatPanelState | null>(null);

export function ChatPanelProvider({ children }: { children: ReactNode }) {
    const router = useRouter();
    const [isOpen, setIsOpen] = useState(false);
    const [pageContext, setPageContextState] = useState<PageChatContext>({
        type: 'general',
    });
    const [activeConversationId, setActiveConversationId] = useState<
        string | null
    >(null);
    const [contextEnabled, setContextEnabled] = useState(true);

    const openChat = useCallback((conversationId?: string) => {
        // Passing `undefined` (no arg) means "open in fresh state" — clear
        // the active conversation so the panel renders the empty state.
        setActiveConversationId(conversationId ?? null);
        setIsOpen(true);
    }, []);

    const closeChat = useCallback(() => {
        setIsOpen(false);
        setActiveConversationId(null);
    }, []);

    const toggleChat = useCallback(() => setIsOpen((v) => !v), []);

    const setPageContext = useCallback(
        (ctx: PageChatContext) => setPageContextState(ctx),
        [],
    );

    const toggleContextEnabled = useCallback(
        () => setContextEnabled((v) => !v),
        [],
    );

    const navigateToExpanded = useCallback(
        (conversationId: string) => {
            setActiveConversationId(conversationId);
            setIsOpen(false);
            router.push(`/chats/${conversationId}`);
        },
        [router],
    );

    return (
        <ChatPanelCtx.Provider
            value={{
                isOpen,
                pageContext,
                contextEnabled,
                activeConversationId,
                openChat,
                closeChat,
                toggleChat,
                setPageContext,
                toggleContextEnabled,
                navigateToExpanded,
            }}
        >
            {children}
        </ChatPanelCtx.Provider>
    );
}

export function useChatPanel(): ChatPanelState {
    const ctx = useContext(ChatPanelCtx);
    if (!ctx) {
        throw new Error('useChatPanel must be used within a ChatPanelProvider');
    }
    return ctx;
}
