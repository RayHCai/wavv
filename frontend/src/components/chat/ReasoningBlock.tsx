'use client';

import { useState, useEffect, useRef } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { phaseEntrance, collapseTransition, noMotion } from './chat-animations';
import { cn } from '@/lib/utils';

interface ReasoningBlockProps {
    text: string;
    /** Whether reasoning tokens are still arriving */
    isComplete: boolean;
    reduceMotion?: boolean;
}

export function ReasoningBlock({
    text,
    isComplete,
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

    return (
        <motion.div {...entrance}>
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="flex items-center gap-1.5 font-sans text-[11px] font-medium text-dashboard-text-muted hover:text-dashboard-text-body cursor-pointer mb-1"
            >
                <Brain className="h-3 w-3 text-(--accent)" />
                <motion.span
                    animate={{ rotate: expanded ? 90 : 0 }}
                    transition={{ duration: 0.2 }}
                    className="inline-flex"
                >
                    <ChevronRight className="h-3 w-3" />
                </motion.span>
                {expanded ? 'Hide reasoning' : 'Show reasoning'}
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
                                'rounded-lg bg-accent-subtle/20 border border-dashboard-border-light p-3 max-h-48 overflow-y-auto',
                                !isComplete && 'reasoning-shimmer',
                            )}
                        >
                            <pre className="whitespace-pre-wrap break-words font-sans text-[11px] leading-relaxed text-dashboard-text-muted">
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
