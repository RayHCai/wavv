'use client';

import { useState, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { FileText, Eye, ExternalLink, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useDocumentViewer } from '@/contexts/DocumentViewerContext';
import { type AggregatedSource } from '@/hooks/useChatConversation';

// ─── Color palette for source number badges ─────────────────────────────────

const SOURCE_COLORS = [
    '#0c4a6e', // deep blue
    '#7c2d12', // brown
    '#166534', // green
    '#6b21a8', // purple
    '#b45309', // amber
    '#be185d', // pink
    '#0e7490', // cyan
    '#4338ca', // indigo
];

function getSourceColor(index: number): string {
    return SOURCE_COLORS[index % SOURCE_COLORS.length];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Derive a document type badge label from the document name. */
function getDocTypeBadge(name: string | null): string | null {
    if (!name) return null;
    const lower = name.toLowerCase();

    // SEC filings
    if (lower.includes('10-k')) return '10-K';
    if (lower.includes('10-q')) return '10-Q';
    if (lower.includes('8-k')) return '8-K';

    // By extension
    const ext = lower.split('.').pop();
    switch (ext) {
        case 'xlsx':
        case 'xls':
            return 'XLSX';
        case 'csv':
            return 'CSV';
        case 'docx':
        case 'doc':
            return 'DOCX';
        case 'pdf':
            return 'PDF';
        case 'pptx':
        case 'ppt':
            return 'PPTX';
        default:
            break;
    }

    // Content patterns
    if (lower.includes('fasb') || lower.includes('asc ')) return 'FASB';
    if (lower.includes('memo')) return 'MEMO';

    return null;
}

/** Summarise the pages referenced for a source. */
function pagesSummary(
    citations: { pageNumber: number | null }[],
): string | null {
    const pages = citations
        .map((c) => c.pageNumber)
        .filter((p): p is number => p !== null);
    if (pages.length === 0) return null;

    const unique = [...new Set(pages)].sort((a, b) => a - b);
    if (unique.length === 1) return `p. ${unique[0]}`;
    return `pp. ${unique[0]}–${unique[unique.length - 1]}`;
}

// ─── SourceCard ──────────────────────────────────────────────────────────────

interface SourceCardProps {
    source: AggregatedSource;
}

function SourceCard({ source }: SourceCardProps) {
    const { getToken } = useAuth();
    const { openDocumentAtCitation, getOrFetchDownloadUrl } =
        useDocumentViewer();
    const [isLoading, setIsLoading] = useState(false);

    const handleClick = useCallback(async () => {
        // Web sources open in a new tab instead of the document viewer.
        if (source.sourceUrl) {
            window.open(source.sourceUrl, '_blank', 'noopener,noreferrer');
            return;
        }

        if (isLoading) return;
        setIsLoading(true);
        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            const data = await getOrFetchDownloadUrl(token, source.documentId);

            const firstCitation = source.citations[0];
            openDocumentAtCitation(
                source.documentId,
                data.originalName ?? source.documentName ?? 'Document',
                data.signedS3Url,
                {
                    pageNumber: firstCitation?.pageNumber ?? null,
                    snippet: firstCitation?.snippet ?? null,
                    citationId: firstCitation?.id ?? null,
                },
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
        isLoading,
        source,
        getToken,
        openDocumentAtCitation,
        getOrFetchDownloadUrl,
    ]);

    const typeBadge = source.sourceUrl
        ? 'WEB'
        : getDocTypeBadge(source.documentName);
    const pages = source.sourceUrl ? null : pagesSummary(source.citations);
    const color = getSourceColor(source.number - 1);

    return (
        <button
            onClick={handleClick}
            className="w-full text-left flex items-start gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2.5 hover:border-gray-300 hover:bg-gray-50 transition-colors group"
        >
            {/* Number badge */}
            <div
                className="h-6 w-6 rounded-md flex items-center justify-center shrink-0 mt-0.5"
                style={{ backgroundColor: color }}
            >
                <span className="text-white text-[11px] font-bold leading-none">
                    {source.number}
                </span>
            </div>

            {/* Content */}
            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium text-gray-900 truncate leading-snug">
                        {source.documentName ?? 'Untitled document'}
                    </span>
                    {isLoading && (
                        <Loader2 className="h-3 w-3 animate-spin text-gray-400 shrink-0" />
                    )}
                </div>

                <div className="flex items-center gap-1.5 mt-1">
                    {typeBadge && (
                        <Badge
                            variant="outline"
                            className="text-[9px] font-semibold px-1.5 py-0 h-auto rounded-sm text-gray-500 border-gray-200 bg-gray-50"
                        >
                            {typeBadge}
                        </Badge>
                    )}
                    {pages && (
                        <span className="text-[11px] text-gray-400">
                            {pages}
                        </span>
                    )}
                    <span className="text-[11px] text-gray-400">
                        {source.citations.length}{' '}
                        {source.citations.length === 1
                            ? 'reference'
                            : 'references'}
                    </span>
                </div>
            </div>

            {/* Preview / external link icon */}
            {source.sourceUrl ? (
                <ExternalLink className="h-3.5 w-3.5 text-gray-300 group-hover:text-gray-500 shrink-0 mt-1 transition-colors" />
            ) : (
                <Eye className="h-3.5 w-3.5 text-gray-300 group-hover:text-gray-500 shrink-0 mt-1 transition-colors" />
            )}
        </button>
    );
}

// ─── SourcesSidebar ──────────────────────────────────────────────────────────

interface SourcesSidebarProps {
    sources: AggregatedSource[];
}

export function SourcesSidebar({ sources }: SourcesSidebarProps) {
    return (
        <div className="hidden lg:flex flex-col w-64 shrink-0 border-l border-gray-200 bg-gray-50/50 h-full">
            {/* Header */}
            <div className="px-4 pt-5 pb-3 shrink-0">
                <div className="flex items-center gap-2">
                    <span className="eyebrow text-gray-500">SOURCES</span>
                    {sources.length > 0 && (
                        <Badge
                            variant="outline"
                            className="text-[10px] font-semibold px-1.5 py-0 h-auto rounded-sm text-gray-500 border-gray-200 bg-white"
                        >
                            {sources.length}
                        </Badge>
                    )}
                </div>
            </div>

            {/* Source list */}
            <ScrollArea className="flex-1 min-h-0">
                <div className="px-3 pb-4 space-y-2">
                    {sources.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-10 text-center">
                            <FileText className="h-6 w-6 text-gray-300 mb-2" />
                            <p className="text-xs text-gray-400">
                                Sources will appear here as the conversation
                                progresses.
                            </p>
                        </div>
                    ) : (
                        sources.map((source) => (
                            <SourceCard
                                key={source.documentId}
                                source={source}
                            />
                        ))
                    )}
                </div>
            </ScrollArea>
        </div>
    );
}
