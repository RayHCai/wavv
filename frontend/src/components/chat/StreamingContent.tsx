'use client';

import { Bot } from 'lucide-react';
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
            <motion.div className="flex gap-2.5 items-start" {...entrance}>
                <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 mt-0.5">
                    <Bot className="h-3 w-3 text-(--accent)" />
                </div>
                <span className="font-sans text-[11px] text-destructive">
                    {error}
                </span>
            </motion.div>
        );
    }

    if (!text) return null;

    return (
        <motion.div className="flex gap-2.5" {...entrance}>
            <div className="h-5 w-5 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0 mt-0.5">
                <Bot className="h-3 w-3 text-(--accent)" />
            </div>
            <div className="flex-1 min-w-0">
                <div className="prose prose-sm dark:prose-invert max-w-none font-sans text-[12px] leading-relaxed text-dashboard-text-body [&_p]:mb-1.5 [&_p:last-child]:mb-0 [&_ul]:my-1 [&_li]:my-0 prose-code:text-[11px] prose-code:bg-accent-subtle prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded prose-code:text-(--accent) prose-a:text-(--accent) prose-strong:text-dashboard-text-primary">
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
