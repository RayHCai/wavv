'use client';

import { motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { type Citation } from '@/lib/api';
import { CitationList } from './CitationList';
import { phaseEntrance, noMotion } from './chat-animations';

interface StreamingContentProps {
    text: string;
    isStreaming: boolean;
    error: string | null;
    citations: Citation[];
    reduceMotion?: boolean;
}

export function StreamingContent({
    text,
    isStreaming,
    error,
    citations,
    reduceMotion = false,
}: StreamingContentProps) {
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    if (error) {
        return (
            <motion.div {...entrance}>
                <span className="font-sans text-[12px] text-destructive">
                    {error}
                </span>
            </motion.div>
        );
    }

    if (!text) return null;

    return (
        <motion.div {...entrance}>
            <div className="flex-1 min-w-0">
                <div className="prose prose-sm max-w-none font-sans text-sm leading-normal text-gray-700 [&_p]:mb-2 [&_p:last-child]:mb-0 [&_ul]:my-1.5 [&_li]:my-0 prose-code:text-[13px] prose-code:bg-gray-50 prose-code:border prose-code:border-gray-200 prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded-md prose-code:text-gray-800 prose-pre:bg-gray-50 prose-pre:border prose-pre:border-gray-200 prose-pre:rounded-md prose-pre:p-3 prose-pre:text-[13px] prose-a:text-(--accent) prose-strong:text-gray-800">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {text}
                    </ReactMarkdown>
                    {isStreaming && <span className="streaming-cursor" />}
                </div>
                {citations.length > 0 && (
                    <CitationList
                        citations={citations}
                        reduceMotion={reduceMotion}
                    />
                )}
            </div>
        </motion.div>
    );
}
