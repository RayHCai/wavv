'use client';

import { motion } from 'framer-motion';
import { type Citation, type Document } from '@/lib/api';
import {
    type ToolUseEvent,
    type PendingHilRequest,
} from '@/hooks/useAgentTaskSSE';
import { UserMessage } from './UserMessage';
import { AssistantResponse } from './AssistantResponse';
import { turnEntrance, noMotion } from './chat-animations';

export interface Turn {
    /** Local id while optimistic; AgentTask.id once persisted. */
    id: string;
    agentTaskId: string | null;
    prompt: string;
    response: string | null;
    citations: Citation[];
    createdAt: string;
    error?: string;
    /** True when the run was stopped by the user via the Stop button. */
    interrupted?: boolean;
    /** SSE artifacts preserved after stream completion for post-run display. */
    toolUses?: ToolUseEvent[];
    reasoningText?: string;
    thinkingDuration?: number;
    /** Document produced by the agent for this turn. */
    outputDocument?: Document | null;
}

interface ChatTurnProps {
    turn: Turn;
    /** Is the SSE stream active for this turn? */
    isActive: boolean;
    /** Is this the last turn in the conversation? */
    isLastTurn: boolean;
    /** Is there a currently active task streaming? */
    hasActiveTask: boolean;
    /** Does a conversationId exist? */
    hasConversation: boolean;
    // Live SSE state
    streamedText: string;
    reasoningText: string;
    isThinking: boolean;
    isStreaming: boolean;
    isInterrupted: boolean;
    thinkingStartedAt: number | null;
    reasoningComplete: boolean;
    thinkingDuration: number;
    toolUses: ToolUseEvent[];
    pendingHil: PendingHilRequest | null;
    error: string | null;
    // Callbacks
    onHilSubmit: (response: unknown) => Promise<void>;
    onContinue: (taskId: string) => void;
    isSubmitting: boolean;
    reduceMotion?: boolean;
    /** User's first-name initial for the avatar */
    userInitial?: string;
}

function formatTime(iso: string): string {
    try {
        return new Date(iso).toLocaleTimeString([], {
            hour: 'numeric',
            minute: '2-digit',
        });
    } catch {
        return '';
    }
}

export function ChatTurn({
    turn,
    isActive,
    isLastTurn,
    hasActiveTask,
    hasConversation,
    streamedText,
    reasoningText,
    isThinking,
    isStreaming,
    isInterrupted,
    thinkingStartedAt,
    reasoningComplete,
    thinkingDuration,
    toolUses,
    pendingHil,
    error,
    onHilSubmit,
    onContinue,
    isSubmitting,
    reduceMotion = false,
    userInitial = 'U',
}: ChatTurnProps) {
    // Resolve live vs persisted data. When a turn transitions from active
    // to inactive (stream done), we fall back to SSE artifacts saved on
    // the Turn object so tool traces and reasoning remain visible.
    const liveText = isActive ? streamedText : (turn.response ?? '');
    const liveThinking = isActive && isThinking;
    const liveStreaming = isActive && isStreaming;
    const liveError = turn.error ?? (isActive ? error : null);
    const liveReasoning = isActive ? reasoningText : (turn.reasoningText ?? '');
    const liveTools = isActive ? toolUses : (turn.toolUses ?? []);
    const livePendingHil = isActive ? pendingHil : null;
    const liveThinkingStartedAt = isActive ? thinkingStartedAt : null;
    const liveReasoningComplete = isActive ? reasoningComplete : true;
    const liveThinkingDuration = isActive
        ? thinkingDuration
        : (turn.thinkingDuration ?? 0);
    const showInterrupted =
        turn.interrupted === true || (isActive && isInterrupted);
    const canContinue =
        showInterrupted &&
        isLastTurn &&
        !hasActiveTask &&
        !!turn.agentTaskId &&
        !!hasConversation;

    const entrance = reduceMotion ? noMotion : turnEntrance;

    // Determine if we should show the assistant response area
    const showAssistant =
        liveThinking ||
        liveReasoning.length > 0 ||
        liveTools.length > 0 ||
        Boolean(liveText) ||
        Boolean(liveError) ||
        Boolean(livePendingHil) ||
        showInterrupted ||
        turn.agentTaskId === null; // optimistic turn — show thinking

    const timestamp = formatTime(turn.createdAt);

    return (
        <motion.div className="space-y-5" {...entrance}>
            {/* User message */}
            <UserMessage
                text={turn.prompt}
                userInitial={userInitial}
                timestamp={timestamp}
                reduceMotion={reduceMotion}
            />

            {/* Assistant response timeline */}
            {showAssistant && (
                <AssistantResponse
                    streamedText={liveText}
                    reasoningText={liveReasoning}
                    isThinking={liveThinking || turn.agentTaskId === null}
                    isStreaming={liveStreaming}
                    thinkingStartedAt={liveThinkingStartedAt}
                    reasoningComplete={liveReasoningComplete}
                    thinkingDuration={liveThinkingDuration}
                    toolUses={liveTools}
                    pendingHil={livePendingHil}
                    error={liveError}
                    citations={turn.citations}
                    outputDocument={turn.outputDocument ?? null}
                    showInterrupted={showInterrupted}
                    canContinue={canContinue}
                    onHilSubmit={onHilSubmit}
                    onContinue={() =>
                        turn.agentTaskId && onContinue(turn.agentTaskId)
                    }
                    isSubmitting={isSubmitting}
                    reduceMotion={reduceMotion}
                    timestamp={timestamp}
                    responseDuration={liveThinkingDuration}
                />
            )}
        </motion.div>
    );
}
