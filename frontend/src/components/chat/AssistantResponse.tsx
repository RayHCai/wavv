'use client';

import { AnimatePresence } from 'framer-motion';
import { type Citation, type Document } from '@/lib/api';
import {
    type ToolUseEvent,
    type PendingHilRequest,
} from '@/hooks/useAgentTaskSSE';
import { ThinkingIndicator } from './ThinkingIndicator';
import { ReasoningBlock } from './ReasoningBlock';
import { ToolUseList } from './ToolUseList';
import { HilPrompt } from './HilPrompt';
import { StreamingContent } from './StreamingContent';
import { DocumentCard } from './DocumentCard';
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
    outputDocument: Document | null;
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
    outputDocument,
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
    const showDocument = outputDocument !== null && !isStreaming && !isThinking;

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
        <div className="flex gap-3 items-start">
            {/* Wavv assistant icon — appears once for the entire response */}
            <div className="h-6 w-6 rounded-lg bg-primary flex items-center justify-center shrink-0 mt-0.5">
                <span className="text-white italic text-[10px] leading-none">
                    w
                </span>
            </div>

            {/* Timeline phases */}
            <div className="flex-1 min-w-0 space-y-2.5">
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

                {/* 6. Output document card */}
                {showDocument && outputDocument && (
                    <DocumentCard
                        document={outputDocument}
                        reduceMotion={reduceMotion}
                    />
                )}

                {/* 7. Interrupted marker */}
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
