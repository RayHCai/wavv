'use client';

import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, Brain, Wrench } from 'lucide-react';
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
import { collapseTransition } from './chat-animations';
import { cn } from '@/lib/utils';
import { getToolDisplayName } from './tool-display-names';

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
    timestamp?: string;
    responseDuration?: number;
}

/** Build a short summary string for the collapsed toolchain toggle. */
function toolchainSummary(
    reasoningText: string,
    toolUses: ToolUseEvent[],
    thinkingDuration: number,
): string {
    const parts: string[] = [];
    if (reasoningText.length > 0 && thinkingDuration > 0) {
        parts.push(`Thought for ${thinkingDuration}s`);
    }
    if (toolUses.length > 0) {
        // List unique tool display names (up to 3)
        const seen = new Set<string>();
        const names: string[] = [];
        for (const t of toolUses) {
            const dn = getToolDisplayName(t.tool, t.displayName);
            if (!seen.has(dn)) {
                seen.add(dn);
                names.push(dn);
            }
        }
        const toolLabel =
            names.length <= 3
                ? names.join(', ')
                : `${names.slice(0, 3).join(', ')} +${names.length - 3} more`;
        parts.push(
            `${toolUses.length} tool${toolUses.length !== 1 ? 's' : ''} used (${toolLabel})`,
        );
    }
    return parts.join(' · ');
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
    timestamp,
    responseDuration,
}: AssistantResponseProps) {
    const [toolchainExpanded, setToolchainExpanded] = useState(false);

    const showThinking = isThinking && !streamedText;
    const showReasoning = reasoningText.length > 0;
    const showTools = toolUses.length > 0;
    const showContent = Boolean(streamedText) || Boolean(error);
    const showCitations = citations.length > 0 && !isStreaming && !isThinking;
    const showDocument = outputDocument !== null && !isStreaming && !isThinking;

    // The response is "done" when we have content and are no longer streaming/thinking.
    const isDone = showContent && !isStreaming && !isThinking;
    // Toolchain exists if there's reasoning or tool activity to show.
    const hasToolchain = showReasoning || showTools;

    // When the response is complete, reasoning + tools collapse into an
    // expandable summary above the response text. During streaming they
    // render inline as normal.
    const showToolchainCollapsed = isDone && hasToolchain;
    const showToolchainInline = !isDone && hasToolchain;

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

    const durationLabel =
        responseDuration && responseDuration > 0
            ? `${responseDuration.toFixed(1)}s`
            : null;

    return (
        <div className="space-y-3">
            {/* WAVV label row */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <div className="h-5 w-5 rounded-md bg-primary flex items-center justify-center shrink-0">
                        <span className="text-white italic text-[8px] leading-none">
                            w
                        </span>
                    </div>
                    <span className="eyebrow text-gray-500">WAVV</span>
                </div>
                {(timestamp || durationLabel) && (
                    <span className="text-meta text-gray-400">
                        {[timestamp, durationLabel].filter(Boolean).join(' · ')}
                    </span>
                )}
            </div>

            {/* Timeline phases */}
            <div className="flex-1 min-w-0 space-y-2">
                {/* ---- Collapsed toolchain (post-completion) ---- */}
                {showToolchainCollapsed && (
                    <div>
                        <button
                            type="button"
                            onClick={() => setToolchainExpanded((v) => !v)}
                            className={cn(
                                'group inline-flex items-center gap-1.5 py-1 px-2.5 rounded-md transition-colors duration-150 cursor-pointer max-w-full',
                                'bg-gray-50 hover:bg-gray-100 border border-gray-200/80',
                            )}
                        >
                            <div className="flex items-center gap-1 text-gray-500">
                                {showReasoning && <Brain className="h-3 w-3" />}
                                {showTools && <Wrench className="h-3 w-3" />}
                            </div>
                            <span className="font-sans text-[10px] font-medium text-gray-500 truncate">
                                {toolchainSummary(
                                    reasoningText,
                                    toolUses,
                                    thinkingDuration,
                                )}
                            </span>
                            <motion.span
                                animate={{
                                    rotate: toolchainExpanded ? 90 : 0,
                                }}
                                transition={{ duration: 0.15 }}
                                className="inline-flex"
                            >
                                <ChevronRight className="h-3 w-3 text-gray-400" />
                            </motion.span>
                        </button>

                        <AnimatePresence initial={false}>
                            {toolchainExpanded && (
                                <motion.div
                                    initial={
                                        reduceMotion
                                            ? false
                                            : { height: 0, opacity: 0 }
                                    }
                                    animate={{
                                        height: 'auto',
                                        opacity: 1,
                                    }}
                                    exit={{ height: 0, opacity: 0 }}
                                    transition={collapseTransition}
                                    style={{ overflow: 'hidden' }}
                                >
                                    <div className="mt-2 space-y-2 pl-1 border-l-2 border-gray-200 ml-1 min-w-0">
                                        {showReasoning && (
                                            <ReasoningBlock
                                                text={reasoningText}
                                                isComplete={true}
                                                thinkingDuration={
                                                    thinkingDuration
                                                }
                                                reduceMotion={reduceMotion}
                                            />
                                        )}
                                        {showTools && (
                                            <ToolUseList
                                                tools={toolUses}
                                                reduceMotion={reduceMotion}
                                            />
                                        )}
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>
                )}

                <AnimatePresence mode="sync">
                    {/* 1. Thinking indicator */}
                    {showThinking && (
                        <ThinkingIndicator
                            key="thinking"
                            startedAt={thinkingStartedAt}
                            reduceMotion={reduceMotion}
                        />
                    )}

                    {/* 2. Reasoning block (inline during streaming) */}
                    {showToolchainInline && showReasoning && (
                        <ReasoningBlock
                            key="reasoning"
                            text={reasoningText}
                            isComplete={reasoningComplete}
                            thinkingDuration={thinkingDuration}
                            reduceMotion={reduceMotion}
                        />
                    )}

                    {/* 3. Tool activity (inline during streaming) */}
                    {showToolchainInline && showTools && (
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
