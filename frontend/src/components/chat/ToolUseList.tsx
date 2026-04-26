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
        <motion.div className="space-y-1 min-w-0" {...entrance}>
            <div className="flex items-center gap-1.5 mb-1.5">
                <Wrench className="h-3 w-3 text-gray-500" />
                <span className="font-sans text-[8px] font-medium text-gray-500">
                    Tool activity
                </span>
            </div>
            <AnimatePresence>
                {tools.map((t, idx) => (
                    <motion.div
                        key={t.tool_use_id ?? `${t.tool}-${idx}`}
                        initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.2,
                            ease: 'easeOut',
                        }}
                    >
                        <ToolUseCard tool={t} />
                    </motion.div>
                ))}
            </AnimatePresence>
        </motion.div>
    );
}
