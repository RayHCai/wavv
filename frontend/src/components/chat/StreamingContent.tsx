'use client';

import React, { useMemo, useState, useCallback } from 'react';
import { motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useAuth } from '@clerk/nextjs';
import { AlertTriangle, Loader2 } from 'lucide-react';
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

// ─── Inline citation badge ──────────────────────────────────────────────────

function InlineCitation({
    number,
    citation,
}: {
    number: number;
    citation: Citation;
}) {
    const { getToken } = useAuth();
    const {
        documentId: openDocId,
        openDocumentAtCitation,
        navigateToCitation,
        getOrFetchDownloadUrl,
    } = useDocumentViewer();
    const [isLoading, setIsLoading] = useState(false);

    const citationUrl =
        citation.sourceUrl ??
        (/^https?:\/\//i.test(citation.chunkId) ? citation.chunkId : null);
    const hasDocument = Boolean(citation.documentId);
    const hasUrl = Boolean(citationUrl);
    const isClickable = hasDocument || hasUrl;
    const documentName =
        citation.documentName ??
        citation.documentId ??
        citationUrl ??
        'Document';

    const handleClick = useCallback(async () => {
        // URL-only citations open in a new tab.
        if (!citation.documentId && citationUrl) {
            window.open(citationUrl, '_blank', 'noopener,noreferrer');
            return;
        }

        if (!citation.documentId || isLoading) return;

        const citationLocation = {
            pageNumber: citation.pageNumber ?? null,
            snippet: citation.snippet ?? null,
            citationId: citation.id,
        };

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
        citation.chunkId,
        citationUrl,
        isLoading,
        getToken,
        openDocId,
        openDocumentAtCitation,
        navigateToCitation,
        getOrFetchDownloadUrl,
    ]);

    return (
        <TooltipProvider delayDuration={200}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <span
                        className={`inline-flex items-center justify-center mx-0.5 min-w-[18px] px-1 rounded text-[10px] font-semibold bg-primary/10 text-primary border border-primary/20 transition-colors align-super leading-none ${isClickable ? 'cursor-pointer hover:bg-primary/20' : 'cursor-default'}`}
                        onClick={isClickable ? handleClick : undefined}
                    >
                        {isLoading ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                            number
                        )}
                    </span>
                </TooltipTrigger>
                <TooltipContent
                    side="top"
                    className="max-w-xs text-xs font-medium"
                >
                    {documentName}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Walk React children, replacing `[N]` text with <InlineCitation> badges. */
function injectCitations(
    children: React.ReactNode,
    citations: Citation[],
): React.ReactNode {
    if (citations.length === 0) return children;

    if (typeof children === 'string') {
        const regex = /\[(\d+)\]/g;
        const parts: React.ReactNode[] = [];
        let lastIndex = 0;
        let match;

        while ((match = regex.exec(children)) !== null) {
            if (match.index > lastIndex) {
                parts.push(children.slice(lastIndex, match.index));
            }
            const num = parseInt(match[1], 10);
            const citation = citations[num - 1];
            if (citation) {
                parts.push(
                    <InlineCitation
                        key={`c${match.index}`}
                        number={num}
                        citation={citation}
                    />,
                );
            } else {
                parts.push(match[0]);
            }
            lastIndex = regex.lastIndex;
        }

        if (lastIndex < children.length) {
            parts.push(children.slice(lastIndex));
        }
        return parts.length <= 1 ? (parts[0] ?? '') : <>{parts}</>;
    }

    if (Array.isArray(children)) {
        return children.map((child, i) => (
            <React.Fragment key={i}>
                {injectCitations(child, citations)}
            </React.Fragment>
        ));
    }

    return children;
}

// ─── Main component ─────────────────────────────────────────────────────────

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

    /* Build component overrides so ReactMarkdown text gets citation badges */
    const mdComponents = useMemo(() => {
        if (citations.length === 0) return undefined;

        const wrap =
            (Tag: string) =>
            ({ _node, children, ...rest }: any) => {
                const El = Tag as React.ElementType;
                return (
                    <El {...rest}>{injectCitations(children, citations)}</El>
                );
            };

        return {
            p: wrap('p'),
            li: wrap('li'),
            td: wrap('td'),
            th: wrap('th'),
            strong: wrap('strong'),
            em: wrap('em'),
        };
    }, [citations]);

    if (error && !text) {
        return (
            <motion.div {...entrance}>
                <div className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-destructive shrink-0 mt-0.5" />
                    <p className="font-sans text-xs text-destructive leading-relaxed">
                        {error}
                    </p>
                </div>
            </motion.div>
        );
    }

    if (!text && !error) return null;

    return (
        <motion.div {...entrance}>
            <div className="flex-1 min-w-0 space-y-2">
                {error && (
                    <div className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2.5">
                        <AlertTriangle className="h-3.5 w-3.5 text-destructive shrink-0 mt-0.5" />
                        <p className="font-sans text-xs text-destructive leading-relaxed">
                            {error}
                        </p>
                    </div>
                )}
                <div className="prose prose-sm max-w-none font-serif text-xs leading-relaxed text-gray-800 [&_p]:mb-2.5 [&_p:last-child]:mb-0 [&_ul]:my-2 [&_li]:my-0.5 prose-code:text-[11px] prose-code:font-mono prose-code:bg-gray-50 prose-code:border prose-code:border-gray-200 prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded-md prose-code:text-gray-800 prose-pre:bg-gray-50 prose-pre:border prose-pre:border-gray-200 prose-pre:rounded-md prose-pre:p-2 prose-pre:text-[11px] prose-a:text-(--accent) prose-strong:text-gray-900 prose-strong:font-semibold">
                    <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={mdComponents}
                    >
                        {text}
                    </ReactMarkdown>
                    {isStreaming && <span className="streaming-cursor" />}
                </div>
            </div>
        </motion.div>
    );
}
