'use client';

import { motion } from 'framer-motion';
import { messagePop, noMotion } from './chat-animations';

interface UserMessageProps {
    text: string;
    reduceMotion?: boolean;
}

export function UserMessage({ text, reduceMotion = false }: UserMessageProps) {
    const entrance = reduceMotion ? noMotion : messagePop;

    return (
        <motion.div className="flex justify-end" {...entrance}>
            <div className="max-w-[80%] px-3 py-2 rounded-xl rounded-br-sm bg-(--accent) text-white font-sans text-[12px] leading-relaxed">
                {text}
            </div>
        </motion.div>
    );
}
