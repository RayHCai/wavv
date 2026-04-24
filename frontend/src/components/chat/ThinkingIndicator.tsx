'use client';

import { Loader2 } from 'lucide-react';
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
            <Loader2 className="h-3.5 w-3.5 text-gray-500 animate-spin" />
            <span className="font-sans text-[10px] font-medium text-gray-500">
                {elapsed > 0 ? `Thinking for ${elapsed}s` : 'Thinking...'}
            </span>
        </motion.div>
    );
}
