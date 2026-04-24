'use client';

import { useState, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { FileText, Eye, Loader2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { type Citation } from '@/lib/api';
import { useDocumentViewer } from '@/contexts/DocumentViewerContext';
import { phaseEntrance, noMotion } from './chat-animations';

interface CitationListProps {
    citations: Citation[];
    reduceMotion?: boolean;
}

function CitationPill({ citation }: { citation: Citation }) {
    const { getToken } = useAuth();
    const {
        documentId: openDocId,
        openDocumentAtCitation,
        navigateToCitation,
        getOrFetchDownloadUrl,
    } = useDocumentViewer();
    const [isLoading, setIsLoading] = useState(false);
    const hasDocument = Boolean(citation.documentId);

    const label =
        citation.documentName ??
        citation.documentId ??
        citation.chunkId.slice(0, 8);
    const page =
        citation.pageNumber !== null && citation.pageNumber !== undefined
            ? ` p.${citation.pageNumber}`
            : '';
    const tooltipText = hasDocument
        ? `${citation.snippet ?? label} — click to preview`
        : (citation.snippet ?? `Chunk ${citation.chunkId}`);

    const handleClick = useCallback(async () => {
        if (!citation.documentId || isLoading) return;

        const citationLocation = {
            pageNumber: citation.pageNumber ?? null,
            snippet: citation.snippet ?? null,
            citationId: citation.id,
        };

        // If same document is already open, just update citation location
        if (openDocId === citation.documentId) {
            navigateToCitation(citationLocation);
            return;
        }

        setIsLoading(true);
        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            const data = await getOrFetchDownloadUrl(
                token,
                citation.documentId,
            );

            openDocumentAtCitation(
                citation.documentId,
                data.originalName ?? citation.documentName ?? 'Document',
                data.signedS3Url,
                citationLocation,
                data.source ?? undefined,
                data.sharepointWebUrl,
                data.mimeType,
            );
        } catch {
            toast.error('Failed to load document');
        } finally {
            setIsLoading(false);
        }
    }, [
        citation.documentId,
        citation.pageNumber,
        citation.snippet,
        citation.id,
        citation.documentName,
        isLoading,
        getToken,
        label,
        openDocId,
        openDocumentAtCitation,
        navigateToCitation,
        getOrFetchDownloadUrl,
    ]);

    const pillClasses = hasDocument
        ? 'inline-flex items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs font-medium text-accent-500 cursor-pointer hover:bg-gray-100 hover:border-gray-300 transition-colors'
        : 'inline-flex items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs font-medium text-accent-500 cursor-default hover:bg-gray-100 transition-colors';

    const content = (
        <span
            className={pillClasses}
            onClick={hasDocument ? handleClick : undefined}
        >
            {isLoading ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin text-gray-500" />
            ) : hasDocument ? (
                <Eye className="h-2.5 w-2.5 text-gray-500" />
            ) : (
                <FileText className="h-2.5 w-2.5 text-gray-500" />
            )}
            <span className="max-w-28 truncate">
                {label}
                {page}
            </span>
        </span>
    );

    return (
        <TooltipProvider delayDuration={200}>
            <Tooltip>
                <TooltipTrigger asChild>{content}</TooltipTrigger>
                <TooltipContent side="top" className="max-w-[240px] text-[8px]">
                    {tooltipText}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

export function CitationList({
    citations,
    reduceMotion = false,
}: CitationListProps) {
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    return (
        <motion.div className="mt-2 flex flex-wrap gap-1" {...entrance}>
            {citations.map((c) => (
                <CitationPill key={c.id} citation={c} />
            ))}
        </motion.div>
    );
}
