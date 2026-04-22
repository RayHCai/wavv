'use client';

import { motion } from 'framer-motion';
import { useThinkingTimer } from './useThinkingTimer';
import { phaseEntrance, noMotion } from './chat-animations';

interface ThinkingIndicatorProps {
    startedAt: number | null;
    reduceMotion?: boolean;
}

export function ThinkingIndicator({
    startedAt,
    reduceMotion = false,
}: ThinkingIndicatorProps) {
    const elapsed = useThinkingTimer(startedAt);
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    return (
        <motion.div className="flex items-center gap-1.5 py-0.5" {...entrance}>
            <ThinkingDots reduceMotion={reduceMotion} />
            <span className="font-sans text-xs text-dashboard-text-muted/70">
                {elapsed > 0 ? `Thinking for ${elapsed}s` : 'Thinking…'}
            </span>
        </motion.div>
    );
}

function ThinkingDots({ reduceMotion }: { reduceMotion: boolean }) {
    if (reduceMotion) {
        return (
            <span className="inline-flex gap-0.5">
                <span className="h-1 w-1 rounded-full bg-dashboard-text-muted/50" />
                <span className="h-1 w-1 rounded-full bg-dashboard-text-muted/50" />
                <span className="h-1 w-1 rounded-full bg-dashboard-text-muted/50" />
            </span>
        );
    }

    return (
        <span className="inline-flex items-center gap-[3px]">
            {[0, 1, 2].map((i) => (
                <motion.span
                    key={i}
                    className="h-1 w-1 rounded-full bg-(--accent)"
                    animate={{ opacity: [0.3, 1, 0.3] }}
                    transition={{
                        duration: 1.4,
                        repeat: Infinity,
                        delay: i * 0.2,
                        ease: 'easeInOut',
                    }}
                />
            ))}
        </span>
    );
}
