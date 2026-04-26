'use client';

import { useState } from 'react';
import { Loader2, Check, X, ChevronRight } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { collapseTransition } from './chat-animations';
import { cn } from '@/lib/utils';
import { type ToolUseEvent } from '@/hooks/useAgentTaskSSE';
import { getToolDisplayName } from './tool-display-names';

interface ToolUseCardProps {
    tool: ToolUseEvent;
}

/** Extract a one-line summary from the tool input */
function getToolSummary(input: unknown): string {
    if (!input || typeof input !== 'object') return '';
    const obj = input as Record<string, unknown>;
    const firstString = Object.values(obj).find(
        (v) => typeof v === 'string',
    ) as string | undefined;
    if (!firstString) return '';
    return firstString.length > 60
        ? firstString.slice(0, 57) + '...'
        : firstString;
}

export function ToolUseCard({ tool }: ToolUseCardProps) {
    const [expanded, setExpanded] = useState(false);
    const hasResult = Boolean(tool.result);
    const errored = tool.result?.is_error;
    const summary = getToolSummary(tool.input);

    return (
        <div className="rounded-md border border-gray-200 bg-gray-50/50 hover:bg-gray-100/50 transition-colors min-w-0 overflow-hidden">
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="flex items-center gap-2 w-full text-left px-3 py-2 cursor-pointer"
            >
                <motion.span
                    animate={{ rotate: expanded ? 90 : 0 }}
                    transition={{ duration: 0.2 }}
                    className="inline-flex shrink-0"
                >
                    <ChevronRight className="h-3 w-3 text-gray-500" />
                </motion.span>
                <span className="inline-flex items-center rounded-full bg-gray-200/70 px-2 py-0.5 text-[10px] font-medium text-gray-700 shrink-0">
                    {getToolDisplayName(tool.tool, tool.displayName)}
                </span>
                {summary && (
                    <span className="font-sans text-[10px] text-gray-500 truncate flex-1 min-w-0">
                        {summary}
                    </span>
                )}
                <span className="shrink-0 ml-auto">
                    {!hasResult ? (
                        <Loader2 className="h-3 w-3 animate-spin text-gray-500" />
                    ) : errored ? (
                        <X className="h-3 w-3 text-destructive" />
                    ) : (
                        <Check className="h-3 w-3 text-emerald-500" />
                    )}
                </span>
            </button>
            <AnimatePresence initial={false}>
                {expanded && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={collapseTransition}
                        style={{ overflow: 'hidden' }}
                    >
                        <div className="px-2 pb-1.5 space-y-1">
                            <pre className="whitespace-pre-wrap break-words [word-break:break-word] rounded bg-accent-50/40 p-1.5 font-sans text-[10px] leading-snug text-gray-500">
                                {JSON.stringify(tool.input, null, 2)}
                            </pre>
                            {tool.result && (
                                <pre
                                    className={cn(
                                        'whitespace-pre-wrap break-words [word-break:break-word] rounded p-1.5 font-sans text-[10px] leading-snug',
                                        errored
                                            ? 'bg-destructive/10 text-destructive'
                                            : 'bg-accent-50/40 text-gray-500',
                                    )}
                                >
                                    {tool.result.content}
                                    {tool.result.truncated &&
                                        '\n...(truncated)'}
                                </pre>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
