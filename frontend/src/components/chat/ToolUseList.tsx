'use client';

import { Wrench } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { type ToolUseEvent } from '@/hooks/useAgentTaskSSE';
import { ToolUseCard } from './ToolUseCard';
import { phaseEntrance, noMotion } from './chat-animations';

interface ToolUseListProps {
    tools: ToolUseEvent[];
    reduceMotion?: boolean;
}

export function ToolUseList({ tools, reduceMotion = false }: ToolUseListProps) {
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    return (
        <motion.div className="space-y-1.5" {...entrance}>
            <div className="flex items-center gap-1.5 mb-1.5">
                <Wrench className="h-3 w-3 text-dashboard-text-muted" />
                <span className="font-sans text-[11px] font-medium text-dashboard-text-muted">
                    Tool activity
                </span>
            </div>
            <AnimatePresence>
                {tools.map((t, idx) => (
                    <motion.div
                        key={t.tool_use_id ?? `${t.tool}-${idx}`}
                        initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.2,
                            delay: reduceMotion ? 0 : Math.min(idx, 10) * 0.05,
                        }}
                    >
                        <ToolUseCard tool={t} />
                    </motion.div>
                ))}
            </AnimatePresence>
        </motion.div>
    );
}
