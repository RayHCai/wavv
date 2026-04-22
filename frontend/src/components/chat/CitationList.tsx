'use client';

import { FileText } from 'lucide-react';
import { motion } from 'framer-motion';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { type Citation } from '@/lib/api';
import { phaseEntrance, noMotion } from './chat-animations';

interface CitationListProps {
    citations: Citation[];
    reduceMotion?: boolean;
}

export function CitationList({
    citations,
    reduceMotion = false,
}: CitationListProps) {
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    return (
        <motion.div className="mt-2 flex flex-wrap gap-1" {...entrance}>
            {citations.map((c) => {
                const label =
                    c.documentName ?? c.documentId ?? c.chunkId.slice(0, 8);
                const page =
                    c.pageNumber !== null && c.pageNumber !== undefined
                        ? ` p.${c.pageNumber}`
                        : '';
                const tooltipText = c.snippet ?? `Chunk ${c.chunkId}`;
                return (
                    <TooltipProvider key={c.id} delayDuration={200}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span className="inline-flex items-center gap-1 rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-[11px] font-medium text-dashboard-text-body cursor-default hover:bg-gray-100 transition-colors">
                                    <FileText className="h-2.5 w-2.5 text-dashboard-text-muted" />
                                    <span className="max-w-32 truncate">
                                        {label}
                                        {page}
                                    </span>
                                </span>
                            </TooltipTrigger>
                            <TooltipContent
                                side="top"
                                className="max-w-xs text-[10px]"
                            >
                                {tooltipText}
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                );
            })}
        </motion.div>
    );
}
