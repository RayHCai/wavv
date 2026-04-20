'use client';

import { Brain } from 'lucide-react';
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
        <motion.div
            className="flex items-center gap-2 rounded-lg border-l-2 border-(--accent) bg-accent-subtle/30 px-3 py-2 thinking-glow"
            {...entrance}
        >
            <Brain className="h-3.5 w-3.5 text-(--accent)" />
            <span className="font-sans text-[11px] text-dashboard-text-muted">
                {elapsed > 0 ? `Thinking for ${elapsed}s` : 'Thinking...'}
            </span>
        </motion.div>
    );
}
