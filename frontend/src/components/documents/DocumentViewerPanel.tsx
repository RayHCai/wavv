'use client';

import {
    X,
    Download,
    FileText,
    Maximize2,
    Minimize2,
    MapPin,
} from 'lucide-react';
import { useState } from 'react';
import {
    useDocumentViewer,
    type CitationLocation,
} from '@/contexts/DocumentViewerContext';
import { type DocumentSource } from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';

const OFFICE_EXTENSIONS = ['.xlsx', '.xls', '.docx', '.doc', '.pptx', '.ppt'];

function getFileCategory(
    name: string | null,
): 'pdf' | 'image' | 'office' | 'other' {
    if (!name) return 'other';
    const lower = name.toLowerCase();
    if (lower.endsWith('.pdf')) return 'pdf';
    if (
        lower.endsWith('.png') ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.gif') ||
        lower.endsWith('.webp') ||
        lower.endsWith('.svg')
    )
        return 'image';
    if (OFFICE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'office';
    return 'other';
}

const SOURCE_LABELS: Record<DocumentSource, string> = {
    TAX_LIBRARY: 'Tax Library',
    USER_UPLOAD: 'Uploaded',
    AGENT: 'Agent Created',
    SHAREPOINT: 'SharePoint',
    WAVV: 'Wavv',
};

/**
 * Build an embed URL for Microsoft Office Online viewer.
 * This renders xlsx/docx/pptx files inline via iframe.
 */
function getOfficeEmbedUrl(fileUrl: string): string {
    return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(fileUrl)}`;
}

function SourceBadge({
    source,
    citationLocation,
}: {
    source: DocumentSource | null;
    citationLocation: CitationLocation | null;
}) {
    if (!source && !citationLocation?.pageNumber) return null;

    return (
        <div className="flex items-center gap-1.5 px-3 pb-1.5 -mt-0.5">
            {source && (
                <span className="rounded-full bg-gray-100 text-gray-600 text-[10px] px-2 py-0.5 font-medium">
                    {SOURCE_LABELS[source]}
                </span>
            )}
            {citationLocation?.pageNumber !== null &&
                citationLocation?.pageNumber !== undefined && (
                    <span className="text-[10px] text-gray-500">
                        p.{citationLocation.pageNumber}
                    </span>
                )}
        </div>
    );
}

function CitationBanner({
    citationLocation,
    onClear,
}: {
    citationLocation: CitationLocation;
    onClear: () => void;
}) {
    const snippet = citationLocation.snippet;
    const truncatedSnippet =
        snippet && snippet.length > 120
            ? snippet.slice(0, 120) + '...'
            : snippet;

    return (
        <div className="mx-3 mt-2 px-3 py-2 bg-accent-500/5 border border-accent-500/20 rounded-lg shrink-0">
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-1.5 min-w-0">
                    <MapPin className="h-3.5 w-3.5 text-accent-500 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                        <p className="text-[11px] font-medium text-gray-700">
                            Showing citation
                            {citationLocation.pageNumber !== null &&
                                citationLocation.pageNumber !== undefined &&
                                ` on page ${citationLocation.pageNumber}`}
                        </p>
                        {truncatedSnippet && (
                            <p className="text-[10px] text-gray-500 mt-0.5 line-clamp-2">
                                &ldquo;{truncatedSnippet}&rdquo;
                            </p>
                        )}
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onClear}
                    className="text-[10px] text-gray-500 hover:text-gray-700 font-medium shrink-0 mt-0.5"
                >
                    Clear
                </button>
            </div>
        </div>
    );
}

export function DocumentViewerPanel() {
    const {
        documentName,
        documentUrl,
        source,
        citationLocation,
        clearCitationHighlight,
        closeDocument,
    } = useDocumentViewer();
    const [isFullscreen, setIsFullscreen] = useState(false);

    if (!documentUrl) return null;

    const category = getFileCategory(documentName);

    const handleDownload = () => {
        window.open(documentUrl, '_blank');
    };

    const renderContent = () => {
        switch (category) {
            case 'pdf': {
                const pdfUrl =
                    citationLocation?.pageNumber !== null &&
                    citationLocation?.pageNumber !== undefined
                        ? `${documentUrl}#page=${citationLocation.pageNumber}`
                        : documentUrl;
                return (
                    <iframe
                        src={pdfUrl}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Document viewer'}
                    />
                );
            }
            case 'image':
                return (
                    <iframe
                        src={documentUrl}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Image viewer'}
                    />
                );
            case 'office':
                return (
                    <iframe
                        src={getOfficeEmbedUrl(documentUrl)}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Office document viewer'}
                    />
                );
            default:
                return (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-white/70">
                        <FileText className="h-12 w-12" />
                        <p className="text-sm">
                            Preview not available for this file type
                        </p>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={handleDownload}
                            className="text-white border-white/30 hover:bg-white/10"
                        >
                            <Download className="h-3.5 w-3.5 mr-1.5" />
                            Download to view
                        </Button>
                    </div>
                );
        }
    };

    return (
        <div className="flex flex-col h-full bg-white border-l border-gray-200">
            {/* Header */}
            <div className="border-b border-gray-200 bg-[#fafafa] shrink-0">
                <div className="flex items-center gap-2 px-3 py-2">
                    <div className="h-6 w-6 bg-[var(--accent-500)]/10 rounded flex items-center justify-center shrink-0">
                        <FileText className="h-3.5 w-3.5 text-[var(--accent-500)]" />
                    </div>
                    <span className="text-sm font-medium text-[#27272a] truncate flex-1">
                        {documentName}
                    </span>

                    <TooltipProvider delayDuration={300}>
                        <div className="flex items-center gap-0.5">
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-[#71717a] hover:text-[#27272a]"
                                        onClick={handleDownload}
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    Download
                                </TooltipContent>
                            </Tooltip>

                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-[#71717a] hover:text-[#27272a]"
                                        onClick={() =>
                                            setIsFullscreen((v) => !v)
                                        }
                                    >
                                        {isFullscreen ? (
                                            <Minimize2 className="h-3.5 w-3.5" />
                                        ) : (
                                            <Maximize2 className="h-3.5 w-3.5" />
                                        )}
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    {isFullscreen
                                        ? 'Exit fullscreen'
                                        : 'Fullscreen'}
                                </TooltipContent>
                            </Tooltip>

                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-[#71717a] hover:text-[#27272a]"
                                        onClick={closeDocument}
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    Close
                                </TooltipContent>
                            </Tooltip>
                        </div>
                    </TooltipProvider>
                </div>

                <SourceBadge
                    source={source}
                    citationLocation={citationLocation}
                />
            </div>

            {/* Citation banner */}
            {citationLocation && (
                <CitationBanner
                    citationLocation={citationLocation}
                    onClear={clearCitationHighlight}
                />
            )}

            {/* Document content */}
            <div className="flex-1 min-h-0 bg-[#525659]">{renderContent()}</div>
        </div>
    );
}
