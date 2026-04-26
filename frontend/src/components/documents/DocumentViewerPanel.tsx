'use client';

import {
    X,
    Download,
    ExternalLink,
    FileText,
    Loader2,
    ZoomIn,
    ZoomOut,
    RotateCcw,
} from 'lucide-react';
import { useState, useEffect, useRef, useCallback } from 'react';
import {
    useDocumentViewer,
    type CitationLocation,
} from '@/contexts/DocumentViewerContext';
import { type DocumentSource } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { DocxViewer } from './DocxViewer';
import { SpreadsheetViewer } from './SpreadsheetViewer';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';

type FileCategory = 'pdf' | 'image' | 'spreadsheet' | 'office' | 'other';

const SPREADSHEET_EXTENSIONS = ['.xlsx', '.xls', '.csv'];

const OFFICE_EXTENSIONS = ['.docx', '.doc', '.pptx', '.ppt'];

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
        if (OFFICE_EXTENSIONS.some((ext) => lower.endsWith(ext)))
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

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 5];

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
        closeDocument,
    } = useDocumentViewer();
    const [zoom, setZoom] = useState(1);
    const zoomRef = useRef(1);
    const contentRef = useRef<HTMLDivElement>(null);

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

    // Reset zoom when document changes
    useEffect(() => {
        setZoom(1);
        zoomRef.current = 1;
    }, [documentUrl]);

    // Ctrl+wheel / trackpad pinch zoom
    useEffect(() => {
        const el = contentRef.current;
        if (!el) return;
        const handleWheel = (e: WheelEvent) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();

            let dy = e.deltaY;
            if (e.deltaMode === 1) dy *= 30;

            const rect = el.getBoundingClientRect();
            const cursorX = e.clientX - rect.left;
            const cursorY = e.clientY - rect.top;

            const oldZoom = zoomRef.current;
            const delta = -dy * 0.003;
            const cappedDelta =
                Math.sign(delta) * Math.min(Math.abs(delta), 0.15);
            let newZoom = Math.min(
                MAX_ZOOM,
                Math.max(MIN_ZOOM, oldZoom * (1 + cappedDelta)),
            );
            if (Math.abs(newZoom - 1) < 0.02) newZoom = 1;

            zoomRef.current = newZoom;
            setZoom(newZoom);

            // Keep point under cursor stable
            const contentX = (el.scrollLeft + cursorX) / oldZoom;
            const contentY = (el.scrollTop + cursorY) / oldZoom;
            requestAnimationFrame(() => {
                el.scrollLeft = contentX * newZoom - cursorX;
                el.scrollTop = contentY * newZoom - cursorY;
            });
        };
        el.addEventListener('wheel', handleWheel, { passive: false });
        return () => el.removeEventListener('wheel', handleWheel);
    }, []);

    const zoomIn = useCallback(() => {
        setZoom((z) => {
            const next = ZOOM_STEPS.find((s) => s > z + 0.001) ?? z;
            zoomRef.current = next;
            return next;
        });
    }, []);

    const zoomOut = useCallback(() => {
        setZoom((z) => {
            const prev =
                [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? z;
            zoomRef.current = prev;
            return prev;
        });
    }, []);

    const resetZoom = useCallback(() => {
        setZoom(1);
        zoomRef.current = 1;
    }, []);

    if (!documentUrl) return null;

    const zoomPercent = Math.round(zoom * 100);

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
            case 'office':
                return (
                    <DocxViewer
                        url={documentUrl}
                        fileName={documentName ?? 'Document'}
                    />
                );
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
            default:
                return (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-white/70">
                        <FileText className="h-12 w-12" />
                        <p className="text-xs text-center px-4">
                            {sharepointWebUrl
                                ? 'Open this document in SharePoint to view it'
                                : 'Preview not available for this file type'}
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
                                Download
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

            {/* Document content */}
            <div className="flex-1 min-h-0 bg-[#525659] flex flex-col">
                {/* Zoom toolbar */}
                <TooltipProvider delayDuration={300}>
                    <div className="flex items-center justify-center gap-1 py-1.5 px-2 bg-[#3e4144] border-b border-white/10 shrink-0">
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-white/70 hover:text-white hover:bg-white/10 disabled:opacity-30"
                                    onClick={zoomOut}
                                    disabled={zoom <= MIN_ZOOM}
                                >
                                    <ZoomOut className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                Zoom out
                            </TooltipContent>
                        </Tooltip>

                        <button
                            onClick={resetZoom}
                            className="text-[11px] text-white/70 hover:text-white tabular-nums min-w-[3rem] text-center"
                        >
                            {zoomPercent}%
                        </button>

                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-white/70 hover:text-white hover:bg-white/10 disabled:opacity-30"
                                    onClick={zoomIn}
                                    disabled={zoom >= MAX_ZOOM}
                                >
                                    <ZoomIn className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                Zoom in
                            </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className={`h-6 w-6 ml-1 ${zoom !== 1 ? 'text-white/70 hover:text-white hover:bg-white/10' : 'invisible'}`}
                                    onClick={resetZoom}
                                    disabled={zoom === 1}
                                >
                                    <RotateCcw className="h-3 w-3" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                Reset zoom
                            </TooltipContent>
                        </Tooltip>
                    </div>
                </TooltipProvider>

                {/* Zoomable content */}
                <div
                    ref={contentRef}
                    className="flex-1 min-h-0 overflow-auto overscroll-contain"
                >
                    <div
                        style={{
                            zoom,
                            width: '100%',
                            height: '100%',
                        }}
                    >
                        {renderContent()}
                    </div>
                </div>
            </div>
        </div>
    );
}
