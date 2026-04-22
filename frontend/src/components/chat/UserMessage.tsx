'use client';

import { CircleUserRound } from 'lucide-react';
import { motion } from 'framer-motion';
import { messagePop, noMotion } from './chat-animations';

interface UserMessageProps {
    text: string;
    reduceMotion?: boolean;
}

export function UserMessage({ text, reduceMotion = false }: UserMessageProps) {
    const entrance = reduceMotion ? noMotion : messagePop;

    return (
        <motion.div className="flex gap-3 items-start" {...entrance}>
            {/* User avatar */}
            <div className="h-6 w-6 rounded-full bg-gray-200 flex items-center justify-center shrink-0 mt-0.5">
                <CircleUserRound className="h-3.5 w-3.5 text-gray-500" />
            </div>
            {/* Message content */}
            <div className="flex-1 min-w-0">
                <p className="font-sans text-[13px] font-medium text-dashboard-text-primary mb-0.5">
                    You
                </p>
                <div className="font-sans text-[13px] leading-relaxed text-dashboard-text-body">
                    {text}
                </div>
            </div>
        </motion.div>
    );
}
