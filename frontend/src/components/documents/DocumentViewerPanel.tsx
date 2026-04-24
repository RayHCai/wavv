'use client';

import {
    X,
    Download,
    ExternalLink,
    FileText,
    Loader2,
    Maximize2,
    Minimize2,
    MapPin,
} from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import {
    useDocumentViewer,
    type CitationLocation,
} from '@/contexts/DocumentViewerContext';
import { type DocumentSource } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { SpreadsheetViewer } from './SpreadsheetViewer';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';

type FileCategory = 'pdf' | 'image' | 'spreadsheet' | 'office' | 'other';

const SPREADSHEET_EXTENSIONS = ['.xlsx', '.xls', '.csv'];
const OTHER_OFFICE_EXTENSIONS = ['.docx', '.doc', '.pptx', '.ppt'];

const MIME_TO_CATEGORY: Record<string, FileCategory> = {
    'application/pdf': 'pdf',
    'image/png': 'image',
    'image/jpeg': 'image',
    'image/gif': 'image',
    'image/webp': 'image',
    'image/svg+xml': 'image',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
        'spreadsheet',
    'application/vnd.ms-excel': 'spreadsheet',
    'text/csv': 'spreadsheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        'office',
    'application/msword': 'office',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation':
        'office',
    'application/vnd.ms-powerpoint': 'office',
};

function getFileCategory(
    name: string | null,
    mimeType?: string | null,
): FileCategory {
    // Try extension first
    if (name) {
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
        if (SPREADSHEET_EXTENSIONS.some((ext) => lower.endsWith(ext)))
            return 'spreadsheet';
        if (OTHER_OFFICE_EXTENSIONS.some((ext) => lower.endsWith(ext)))
            return 'office';
    }
    // Fall back to MIME type
    if (mimeType) {
        return MIME_TO_CATEGORY[mimeType] ?? 'other';
    }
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
        <div className="flex items-center gap-1.5 px-2 pb-1.5 -mt-0.5">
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
    return (
        <div className="mx-3 mt-2 px-2 py-1.5 bg-accent-500/5 border border-accent-500/20 rounded-md shrink-0">
            <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                    <MapPin className="h-3.5 w-3.5 text-accent-500 shrink-0" />
                    <p className="text-[8px] font-medium text-gray-700">
                        Showing citation
                        {citationLocation.pageNumber !== null &&
                            citationLocation.pageNumber !== undefined &&
                            ` on page ${citationLocation.pageNumber}`}
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onClear}
                    className="text-[10px] text-gray-500 hover:text-gray-700 font-medium shrink-0"
                >
                    Clear
                </button>
            </div>
        </div>
    );
}

/** Map file extension → MIME so we can force the correct type on the blob. */
const EXT_TO_MIME: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
};

function inferMimeType(
    name: string | null,
    mime: string | null,
): string | undefined {
    if (mime) return mime;
    if (name) {
        const ext = name.toLowerCase().match(/\.\w+$/)?.[0];
        if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
    }
    return undefined;
}

/**
 * Fetch a remote URL as a blob and return an object URL for inline display.
 * Forces the correct MIME type on the blob so the browser renders it inline
 * instead of triggering a download (which happens when S3 returns
 * Content-Disposition: attachment or Content-Type: application/octet-stream).
 */
function useBlobUrl(
    remoteUrl: string | null,
    enabled: boolean,
    forceMimeType?: string,
) {
    const [blobUrl, setBlobUrl] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const blobUrlRef = useRef<string | null>(null);
    const prevUrlRef = useRef<string | null>(null);

    useEffect(() => {
        if (!enabled || !remoteUrl) {
            if (blobUrlRef.current) {
                URL.revokeObjectURL(blobUrlRef.current);
                blobUrlRef.current = null;
            }
            setBlobUrl(null);
            return;
        }

        // Skip if we already fetched this exact URL
        if (remoteUrl === prevUrlRef.current && blobUrlRef.current) return;
        prevUrlRef.current = remoteUrl;

        // Revoke previous blob if any
        if (blobUrlRef.current) {
            URL.revokeObjectURL(blobUrlRef.current);
            blobUrlRef.current = null;
        }

        let cancelled = false;
        setIsLoading(true);

        fetch(remoteUrl)
            .then((res) => res.blob())
            .then((rawBlob) => {
                if (cancelled) return;
                // Force the correct MIME type — S3 may return
                // application/octet-stream which browsers won't render inline.
                const blob =
                    forceMimeType && rawBlob.type !== forceMimeType
                        ? new Blob([rawBlob], { type: forceMimeType })
                        : rawBlob;
                const url = URL.createObjectURL(blob);
                blobUrlRef.current = url;
                setBlobUrl(url);
            })
            .catch(() => {
                if (!cancelled) setBlobUrl(null);
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [remoteUrl, enabled, forceMimeType]);

    // Revoke on unmount
    useEffect(() => {
        return () => {
            if (blobUrlRef.current) {
                URL.revokeObjectURL(blobUrlRef.current);
                blobUrlRef.current = null;
            }
        };
    }, []);

    return { blobUrl, isLoading };
}

export function DocumentViewerPanel() {
    const {
        documentId,
        documentName,
        documentUrl,
        source,
        citationLocation,
        sharepointWebUrl,
        mimeType,
        clearCitationHighlight,
        closeDocument,
    } = useDocumentViewer();
    const [isFullscreen, setIsFullscreen] = useState(false);

    const category = getFileCategory(documentName, mimeType);

    // Fetch PDFs and images as blobs so Content-Disposition: attachment
    // doesn't trigger a browser download inside the iframe.
    const needsBlob = category === 'pdf' || category === 'image';
    const resolvedMime = inferMimeType(documentName, mimeType ?? null);
    const { blobUrl, isLoading: blobLoading } = useBlobUrl(
        documentUrl,
        needsBlob,
        resolvedMime,
    );

    if (!documentUrl) return null;

    const handleDownload = () => {
        window.open(documentUrl, '_blank');
    };

    const renderContent = () => {
        switch (category) {
            case 'pdf': {
                if (blobLoading || !blobUrl) {
                    return (
                        <div className="w-full h-full flex items-center justify-center text-white/70">
                            <Loader2 className="h-6 w-6 animate-spin" />
                        </div>
                    );
                }
                const pdfUrl =
                    citationLocation?.pageNumber !== null &&
                    citationLocation?.pageNumber !== undefined
                        ? `${blobUrl}#page=${citationLocation.pageNumber}`
                        : blobUrl;
                return (
                    <iframe
                        src={pdfUrl}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Document viewer'}
                    />
                );
            }
            case 'image': {
                if (blobLoading || !blobUrl) {
                    return (
                        <div className="w-full h-full flex items-center justify-center text-white/70">
                            <Loader2 className="h-6 w-6 animate-spin" />
                        </div>
                    );
                }
                return (
                    <div className="w-full h-full flex items-center justify-center p-4 overflow-auto">
                        <img
                            src={blobUrl}
                            alt={documentName ?? 'Image'}
                            className="max-w-full max-h-full object-contain"
                        />
                    </div>
                );
            }
            case 'spreadsheet':
                return (
                    <SpreadsheetViewer
                        url={documentUrl}
                        fileName={documentName ?? 'Spreadsheet'}
                        documentId={documentId!}
                        citationLocation={citationLocation}
                        sharepointWebUrl={sharepointWebUrl}
                    />
                );
            case 'office':
                return (
                    <div className="flex flex-col w-full h-full">
                        <iframe
                            src={getOfficeEmbedUrl(documentUrl)}
                            className="w-full flex-1 border-0"
                            title={documentName ?? 'Office document viewer'}
                        />
                        {sharepointWebUrl && (
                            <div className="shrink-0 flex items-center justify-center gap-1.5 px-2 py-1.5 bg-gray-50 border-t border-gray-200 text-[8px] text-gray-500">
                                <span>Document not loading?</span>
                                <button
                                    type="button"
                                    onClick={() =>
                                        window.open(
                                            sharepointWebUrl,
                                            '_blank',
                                            'noopener,noreferrer',
                                        )
                                    }
                                    className="text-[var(--accent-500)] hover:underline font-medium"
                                >
                                    Open in SharePoint
                                </button>
                            </div>
                        )}
                    </div>
                );
            default:
                return (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-white/70">
                        <FileText className="h-12 w-12" />
                        <p className="text-xs">
                            Preview not available for this file type
                        </p>
                        <div className="flex items-center gap-1.5">
                            {sharepointWebUrl && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                        window.open(
                                            sharepointWebUrl,
                                            '_blank',
                                            'noopener,noreferrer',
                                        )
                                    }
                                    className="text-white border-white/30 hover:bg-white/10"
                                >
                                    <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                                    Open in SharePoint
                                </Button>
                            )}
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
                    </div>
                );
        }
    };

    return (
        <div className="flex flex-col h-full bg-white border-l border-gray-200">
            {/* Header */}
            <div className="border-b border-gray-200 bg-[#fafafa] shrink-0">
                <div className="flex items-center gap-1.5 px-2 py-2">
                    <div className="h-6 w-6 bg-[var(--accent-500)]/10 rounded flex items-center justify-center shrink-0">
                        <FileText className="h-3.5 w-3.5 text-[var(--accent-500)]" />
                    </div>
                    <span className="text-xs font-medium text-[#27272a] truncate flex-1">
                        {documentName}
                    </span>

                    <TooltipProvider delayDuration={300}>
                        <div className="flex items-center gap-0.5">
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 text-[#71717a] hover:text-[#27272a]"
                                        onClick={handleDownload}
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">
                                    Download
                                </TooltipContent>
                            </Tooltip>

                            {sharepointWebUrl && (
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-6 w-6 text-[#71717a] hover:text-[#27272a]"
                                            onClick={() =>
                                                window.open(
                                                    sharepointWebUrl,
                                                    '_blank',
                                                    'noopener,noreferrer',
                                                )
                                            }
                                        >
                                            <ExternalLink className="h-3.5 w-3.5" />
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side="bottom">
                                        Open in SharePoint
                                    </TooltipContent>
                                </Tooltip>
                            )}

                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-6 w-6 text-[#71717a] hover:text-[#27272a]"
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
                                        className="h-6 w-6 text-[#71717a] hover:text-[#27272a]"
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
