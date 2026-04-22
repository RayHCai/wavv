'use client';

import { useState, useEffect, useRef } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { phaseEntrance, collapseTransition, noMotion } from './chat-animations';
import { cn } from '@/lib/utils';

interface ReasoningBlockProps {
    text: string;
    /** Whether reasoning tokens are still arriving */
    isComplete: boolean;
    /** Total seconds the model spent thinking (shown in the toggle label). */
    thinkingDuration: number;
    reduceMotion?: boolean;
}

export function ReasoningBlock({
    text,
    isComplete,
    thinkingDuration,
    reduceMotion = false,
}: ReasoningBlockProps) {
    const [expanded, setExpanded] = useState(true);
    const wasCompleteRef = useRef(false);
    const entrance = reduceMotion ? noMotion : phaseEntrance;
    const textEndRef = useRef<HTMLDivElement>(null);

    // Auto-collapse after reasoning finishes
    useEffect(() => {
        if (isComplete && !wasCompleteRef.current) {
            wasCompleteRef.current = true;
            const timer = setTimeout(() => setExpanded(false), 500);
            return () => clearTimeout(timer);
        }
    }, [isComplete]);

    // Auto-scroll the reasoning text to bottom while streaming
    useEffect(() => {
        if (!isComplete && expanded && textEndRef.current) {
            textEndRef.current.scrollIntoView({ block: 'nearest' });
        }
    }, [text, isComplete, expanded]);

    const label =
        isComplete && thinkingDuration > 0
            ? `Thought for ${thinkingDuration}s`
            : 'Thinking...';

    return (
        <motion.div {...entrance}>
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className={cn(
                    'group inline-flex items-center gap-1.5 py-1 px-2.5 rounded-full transition-colors duration-150 cursor-pointer',
                    'bg-thinking-amber-subtle hover:bg-thinking-amber-subtle/80',
                )}
            >
                {!isComplete && (
                    <Sparkles className="h-3 w-3 text-thinking-amber" />
                )}
                <span className="font-sans text-[11px] font-medium text-thinking-amber">
                    {label}
                </span>
                <motion.span
                    animate={{ rotate: expanded ? 90 : 0 }}
                    transition={{ duration: 0.15 }}
                    className="inline-flex"
                >
                    <ChevronRight className="h-3 w-3 text-thinking-amber" />
                </motion.span>
            </button>

            <AnimatePresence initial={false}>
                {expanded && (
                    <motion.div
                        initial={
                            reduceMotion ? false : { height: 0, opacity: 0 }
                        }
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={collapseTransition}
                        style={{ overflow: 'hidden' }}
                    >
                        <div
                            className={cn(
                                'pl-3 ml-1 border-l-2 border-thinking-amber-border max-h-48 overflow-y-auto mt-1.5',
                                !isComplete && 'reasoning-shimmer',
                            )}
                        >
                            <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-dashboard-text-muted">
                                {text}
                            </pre>
                            <div ref={textEndRef} />
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    );
}
