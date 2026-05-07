'use client';

import { useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Loader2, Minimize2, Trash2 } from 'lucide-react';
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
import { SourcesSidebar } from './SourcesSidebar';

interface ExpandedChatViewProps {
    conversationId: string;
}

export function ExpandedChatView({
    conversationId: urlConversationId,
}: ExpandedChatViewProps) {
    const router = useRouter();
    const { closeChat, openChat } = useChatPanel();

    // Close the side panel when expanded view mounts
    useEffect(() => {
        closeChat();
    }, [closeChat]);

    const handleDeleteSuccess = useCallback(() => {
        router.push('/chats');
    }, [router]);

    const chat = useChatConversation({
        initialConversationId: urlConversationId,
        onDeleteSuccess: handleDeleteSuccess,
    });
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
        isThinking,
        isStreaming,
        isInterrupted,
        error,
        toolUses,
        pendingHil,
        thinkingStartedAt,
        questionsCount,
        sourcesCount,
        aggregatedSources,
        scopeTags,
        inputPlaceholder,
        userInitial,
        pageContext,
        handleSend,
        handleStop,
        handleContinueFromInterrupted,
        handleHilSubmit,
        handleDeleteConversation,
        handleKeyDown,
        attachedDocuments,
        handleAttachDocument,
        handleRemoveDocument,
        scrollRef,
        textareaRef,
    } = chat;

    const handleCollapseToPanel = () => {
        openChat(urlConversationId);
        router.back();
    };

    return (
        <div className="flex flex-col h-full bg-white">
            {/* ── Header ── */}
            <div className="pl-3 pr-6 md:pl-5 md:pr-10 py-4 border-b border-gray-100 bg-white shrink-0">
                <div className="flex items-center gap-3">
                    <TooltipProvider delayDuration={300}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md shrink-0"
                                    onClick={() => router.back()}
                                >
                                    <ArrowLeft className="h-4 w-4" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                <p>Go back</p>
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>

                    {conversationTitle && (
                        <h1 className="font-serif text-xl md:text-2xl font-normal text-gray-900 tracking-tight leading-none truncate">
                            {conversationTitle}
                        </h1>
                    )}

                    {turns.length > 0 && (
                        <div className="flex items-center flex-wrap gap-1.5 text-[12px] text-gray-400 font-medium shrink-0">
                            <span>
                                {questionsCount}{' '}
                                {questionsCount === 1
                                    ? 'question'
                                    : 'questions'}
                            </span>
                            {sourcesCount > 0 && (
                                <>
                                    <span>·</span>
                                    <span>
                                        {sourcesCount}{' '}
                                        {sourcesCount === 1
                                            ? 'source cited'
                                            : 'sources cited'}
                                    </span>
                                </>
                            )}
                            {pageContext.label && (
                                <>
                                    <span>·</span>
                                    <span className="text-gray-500">
                                        scope:
                                    </span>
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

                    <div className="flex items-center gap-1 ml-auto shrink-0">
                        <TooltipProvider delayDuration={300}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md"
                                        onClick={handleCollapseToPanel}
                                    >
                                        <Minimize2 className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                    <p>Collapse to panel</p>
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
                                            className="h-7 w-7 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-md"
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
                    </div>
                </div>
            </div>

            {/* ── Two-column body ── */}
            <div className="flex flex-1 min-h-0">
                {/* Main content */}
                <div className="flex-1 min-w-0 flex flex-col">
                    {isLoadingConversation && turns.length === 0 ? (
                        <div className="flex-1 flex flex-col items-center justify-center">
                            <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
                            <p className="font-sans text-sm text-gray-400 mt-3">
                                Loading conversation...
                            </p>
                        </div>
                    ) : (
                        <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
                            <div className="px-6 md:px-10 py-8 space-y-10 max-w-3xl">
                                {turns.map((turn) => (
                                    <ChatTurn
                                        key={turn.id}
                                        turn={turn}
                                        isActive={
                                            turn.agentTaskId === activeTaskId &&
                                            activeTaskId !== null
                                        }
                                        isLastTurn={
                                            turn.id ===
                                            turns[turns.length - 1]?.id
                                        }
                                        hasActiveTask={Boolean(activeTaskId)}
                                        hasConversation={Boolean(
                                            conversationId,
                                        )}
                                        streamedText={streamedText}
                                        isThinking={isThinking}
                                        isStreaming={isStreaming}
                                        isInterrupted={isInterrupted}
                                        thinkingStartedAt={thinkingStartedAt}
                                        toolUses={toolUses}
                                        pendingHil={pendingHil}
                                        error={error}
                                        onHilSubmit={handleHilSubmit}
                                        onContinue={
                                            handleContinueFromInterrupted
                                        }
                                        isSubmitting={isSubmitting}
                                        userInitial={userInitial}
                                    />
                                ))}
                            </div>
                        </ScrollArea>
                    )}

                    {/* Input */}
                    <div className="px-6 md:px-10 py-3 shrink-0 bg-white border-t border-gray-100">
                        <div className="max-w-3xl">
                            <InputBar
                                input={input}
                                setInput={setInput}
                                textareaRef={textareaRef}
                                onKeyDown={handleKeyDown}
                                onSend={handleSend}
                                onStop={handleStop}
                                isRunning={Boolean(activeTaskId)}
                                disabled={isSubmitting || Boolean(activeTaskId)}
                                placeholder={inputPlaceholder}
                                scopeTags={scopeTags}
                                attachedDocuments={attachedDocuments}
                                onAttachDocument={handleAttachDocument}
                                onRemoveDocument={handleRemoveDocument}
                            />
                        </div>
                    </div>
                </div>

                {/* Sources sidebar */}
                <SourcesSidebar sources={aggregatedSources} />
            </div>
        </div>
    );
}
