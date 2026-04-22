'use client';

import { Sparkles } from 'lucide-react';
import { motion } from 'framer-motion';
import { useThinkingTimer } from './useThinkingTimer';
import { phaseEntrance, noMotion } from './chat-animations';
import { cn } from '@/lib/utils';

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
        <motion.div className="flex items-center gap-2 py-1" {...entrance}>
            <div
                className={cn(
                    'h-5 w-5 rounded-md bg-thinking-amber-subtle flex items-center justify-center',
                    !reduceMotion && 'thinking-sparkle-pulse',
                )}
            >
                <Sparkles className="h-3 w-3 text-thinking-amber" />
            </div>
            <span className="font-sans text-[12px] font-medium text-thinking-amber">
                {elapsed > 0 ? `Thinking for ${elapsed}s` : 'Thinking...'}
            </span>
        </motion.div>
    );
}
