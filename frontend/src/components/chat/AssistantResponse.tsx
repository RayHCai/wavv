'use client';

import { Bot } from 'lucide-react';
import { AnimatePresence } from 'framer-motion';
import { type Citation } from '@/lib/api';
import {
    type ToolUseEvent,
    type PendingHilRequest,
} from '@/hooks/useAgentTaskSSE';
import { ThinkingIndicator } from './ThinkingIndicator';
import { ReasoningBlock } from './ReasoningBlock';
import { ToolUseList } from './ToolUseList';
import { HilPrompt } from './HilPrompt';
import { StreamingContent } from './StreamingContent';
import { InterruptedMarker } from './InterruptedMarker';

interface AssistantResponseProps {
    streamedText: string;
    reasoningText: string;
    isThinking: boolean;
    isStreaming: boolean;
    thinkingStartedAt: number | null;
    reasoningComplete: boolean;
    thinkingDuration: number;
    toolUses: ToolUseEvent[];
    pendingHil: PendingHilRequest | null;
    error: string | null;
    citations: Citation[];
    showInterrupted: boolean;
    canContinue: boolean;
    onHilSubmit: (response: unknown) => Promise<void>;
    onContinue: () => void;
    isSubmitting: boolean;
    reduceMotion?: boolean;
}

export function AssistantResponse({
    streamedText,
    reasoningText,
    isThinking,
    isStreaming,
    thinkingStartedAt,
    reasoningComplete,
    thinkingDuration,
    toolUses,
    pendingHil,
    error,
    citations,
    showInterrupted,
    canContinue,
    onHilSubmit,
    onContinue,
    isSubmitting,
    reduceMotion = false,
}: AssistantResponseProps) {
    const showThinking = isThinking && !streamedText;
    const showReasoning = reasoningText.length > 0;
    const showTools = toolUses.length > 0;
    const showContent = Boolean(streamedText) || Boolean(error);
    const showCitations = citations.length > 0 && !isStreaming && !isThinking;

    // If nothing to show, render nothing
    if (
        !showThinking &&
        !showReasoning &&
        !showTools &&
        !showContent &&
        !pendingHil &&
        !showInterrupted
    ) {
        return null;
    }

    return (
        <div className="flex gap-2.5">
            {/* Shared Bot icon */}
            <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 mt-0.5">
                <Bot className="h-3 w-3 text-(--accent)" />
            </div>

            {/* Timeline phases */}
            <div className="flex-1 min-w-0 space-y-2">
                <AnimatePresence mode="sync">
                    {/* 1. Thinking indicator */}
                    {showThinking && (
                        <ThinkingIndicator
                            key="thinking"
                            startedAt={thinkingStartedAt}
                            reduceMotion={reduceMotion}
                        />
                    )}

                    {/* 2. Reasoning block */}
                    {showReasoning && (
                        <ReasoningBlock
                            key="reasoning"
                            text={reasoningText}
                            isComplete={reasoningComplete}
                            thinkingDuration={thinkingDuration}
                            reduceMotion={reduceMotion}
                        />
                    )}

                    {/* 3. Tool activity */}
                    {showTools && (
                        <ToolUseList
                            key="tools"
                            tools={toolUses}
                            reduceMotion={reduceMotion}
                        />
                    )}

                    {/* 4. HIL prompt */}
                    {pendingHil && (
                        <HilPrompt
                            key="hil"
                            request={pendingHil}
                            onSubmit={onHilSubmit}
                            reduceMotion={reduceMotion}
                        />
                    )}
                </AnimatePresence>

                {/* 5. Streaming content (outside AnimatePresence to avoid
                    exit animation on the main content) */}
                {showContent && (
                    <StreamingContent
                        text={streamedText}
                        isStreaming={isStreaming}
                        error={error}
                        citations={showCitations ? citations : []}
                        reduceMotion={reduceMotion}
                    />
                )}

                {/* 6. Interrupted marker */}
                {showInterrupted && (
                    <InterruptedMarker
                        canContinue={canContinue}
                        onContinue={onContinue}
                        isSubmitting={isSubmitting}
                        reduceMotion={reduceMotion}
                    />
                )}
            </div>
        </div>
    );
}
