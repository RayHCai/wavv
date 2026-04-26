'use client';

import {
    MessageSquare,
    X,
    Loader2,
    Pencil,
    Maximize2,
    MoreHorizontal,
} from 'lucide-react';
import { useChatPanel } from '@/contexts/ChatPanelContext';
import { useChatConversation } from '@/hooks/useChatConversation';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { ChatTurn } from './ChatTurn';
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
                        className="fixed bottom-5 right-5 z-40 h-10 w-10 rounded-lg transition-all duration-200 bg-primary text-white hover:bg-accent-500 hover:scale-105 md:bottom-5 md:right-5"
                        style={{
                            bottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))',
                        }}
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
    const { isOpen, closeChat, navigateToExpanded } = useChatPanel();

    const chat = useChatConversation();
    const {
        conversationId,
        conversationTitle,
        turns,
        activeTaskId,
        input,
        setInput,
        isSubmitting,
        isLoadingConversation,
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
        questionsCount,
        sourcesCount,
        scopeTags,
        inputPlaceholder,
        userInitial,
        pageContext,
        handleSend,
        handleStop,
        handleContinueFromInterrupted,
        handleHilSubmit,
        handleNewChat,
        handleDeleteConversation,
        handleKeyDown,
        scrollRef,
        textareaRef,
        fileInputRef,
    } = chat;

    if (!isOpen) return null;

    return (
        <div className="flex flex-col h-full bg-white border-l border-gray-200">
            {/* ── Header ── */}
            <div className="px-4 pt-3 pb-2 border-b border-gray-100 bg-white shrink-0">
                <div className="flex items-center justify-between mb-1">
                    <span className="eyebrow text-gray-400">
                        RESEARCH THREAD
                    </span>
                    <div className="flex items-center gap-0.5">
                        {conversationId && (
                            <TooltipProvider delayDuration={300}>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-6 w-6 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md"
                                            onClick={handleNewChat}
                                        >
                                            <Pencil className="h-3 w-3" />
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        <p>New chat</p>
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )}
                        <TooltipProvider delayDuration={300}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md"
                                        onClick={() =>
                                            conversationId &&
                                            navigateToExpanded(conversationId)
                                        }
                                        disabled={!conversationId}
                                    >
                                        <Maximize2 className="h-3 w-3" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Expand to full page</p>
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        {conversationId && (
                            <TooltipProvider delayDuration={300}>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-6 w-6 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md"
                                            onClick={handleDeleteConversation}
                                        >
                                            <MoreHorizontal className="h-3 w-3" />
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        <p>More options</p>
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )}
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md"
                            onClick={closeChat}
                            aria-label="Close chat panel"
                        >
                            <X className="h-3 w-3" />
                        </Button>
                    </div>
                </div>

                {/* Conversation title */}
                {conversationTitle && (
                    <h2 className="font-serif text-base font-normal text-gray-900 tracking-tight leading-snug mb-1.5">
                        {conversationTitle}
                    </h2>
                )}

                {/* Stats bar */}
                {turns.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-400 font-medium">
                        <span>
                            {questionsCount}{' '}
                            {questionsCount === 1 ? 'question' : 'questions'}
                        </span>
                        {sourcesCount > 0 && (
                            <>
                                <span>·</span>
                                <span>
                                    {sourcesCount}{' '}
                                    {sourcesCount === 1 ? 'source' : 'sources'}
                                </span>
                            </>
                        )}
                        {pageContext.label && (
                            <>
                                <span>·</span>
                                <Badge
                                    variant="outline"
                                    className="font-sans text-[10px] font-medium gap-1 text-gray-600 bg-gray-50 border-gray-200 px-1.5 py-0 h-auto rounded-sm"
                                >
                                    <span className="h-1.5 w-1.5 rounded-full bg-red-500 shrink-0" />
                                    {pageContext.label}
                                </Badge>
                            </>
                        )}
                    </div>
                )}
            </div>

            {/* ── Empty state vs. message list ── */}
            {turns.length === 0 && !isLoadingConversation ? (
                <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-6">
                    <div className="h-10 w-10 rounded-lg bg-primary flex items-center justify-center mb-5">
                        <span className="text-white italic text-lg leading-none">
                            w
                        </span>
                    </div>
                    <p className="font-serif text-xl text-gray-900 tracking-tight">
                        How can I help you?
                    </p>
                    <p className="font-sans text-xs text-gray-400 mt-2 max-w-[220px] text-center leading-normal">
                        {pageContext.type !== 'general'
                            ? `Context: ${contextLabel(pageContext.type)}${pageContext.label ? ` — ${pageContext.label}` : ''}`
                            : 'Ask anything about your workspace'}
                    </p>
                </div>
            ) : (
                <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
                    <div className="px-4 py-5 space-y-8">
                        {isLoadingConversation && turns.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-10">
                                <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
                                <p className="font-sans text-[11px] text-gray-400 mt-2">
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
                                    userInitial={userInitial}
                                />
                            ))
                        )}
                    </div>
                </ScrollArea>
            )}

            {/* ── Input (always anchored at bottom) ── */}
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
                    placeholder={inputPlaceholder}
                    scopeTags={scopeTags}
                />
            </div>
        </div>
    );
}
