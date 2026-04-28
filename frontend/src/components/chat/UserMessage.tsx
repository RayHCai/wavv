'use client';

import { motion } from 'framer-motion';
import { InputDocumentCard } from './InputDocumentCard';
import { messagePop, noMotion } from './chat-animations';

interface UserMessageProps {
    text: string;
    userInitial?: string;
    timestamp?: string;
    inputDocumentIds?: string[];
    reduceMotion?: boolean;
}

const AVATAR_COLORS = [
    '#8B4513',
    '#6B4226',
    '#7B3F00',
    '#5C4033',
    '#704214',
    '#654321',
];

function getAvatarColor(initial: string): string {
    return AVATAR_COLORS[initial.charCodeAt(0) % AVATAR_COLORS.length];
}

export function UserMessage({
    text,
    userInitial = 'U',
    timestamp,
    inputDocumentIds,
    reduceMotion = false,
}: UserMessageProps) {
    const entrance = reduceMotion ? noMotion : messagePop;

    return (
        <motion.div className="space-y-3" {...entrance}>
            {/* Label row */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <div
                        className="h-5 w-5 rounded-full flex items-center justify-center shrink-0"
                        style={{ backgroundColor: getAvatarColor(userInitial) }}
                    >
                        <span className="text-white text-[10px] font-semibold leading-none">
                            {userInitial}
                        </span>
                    </div>
                    <span className="eyebrow text-gray-500">YOU ASKED</span>
                </div>
                {timestamp && (
                    <span className="text-meta text-gray-400">{timestamp}</span>
                )}
            </div>
            {/* Message content — serif, body-weight */}
            <p className="font-serif text-xs leading-relaxed text-gray-900">
                {text}
            </p>
            {/* Attached documents */}
            {inputDocumentIds && inputDocumentIds.length > 0 && (
                <div className="space-y-1.5">
                    {inputDocumentIds.map((id) => (
                        <InputDocumentCard
                            key={id}
                            documentId={id}
                            reduceMotion={reduceMotion}
                        />
                    ))}
                </div>
            )}
        </motion.div>
    );
}
