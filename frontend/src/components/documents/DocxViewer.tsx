'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Loader2, AlertCircle, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';

const ZOOM_STEPS = [50, 75, 100, 125, 150, 200];
const DEFAULT_ZOOM = 100;

interface DocxViewerProps {
    url: string;
    fileName: string;
}

export function DocxViewer({ url, fileName }: DocxViewerProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [zoom, setZoom] = useState(DEFAULT_ZOOM);

    const zoomIn = useCallback(() => {
        setZoom((z) => {
            const next = ZOOM_STEPS.find((s) => s > z);
            return next ?? z;
        });
    }, []);

    const zoomOut = useCallback(() => {
        setZoom((z) => {
            const prev = [...ZOOM_STEPS].reverse().find((s) => s < z);
            return prev ?? z;
        });
    }, []);

    const resetZoom = useCallback(() => setZoom(DEFAULT_ZOOM), []);

    useEffect(() => {
        if (!url) return;

        let cancelled = false;
        setIsLoading(true);
        setError(null);

        (async () => {
            try {
                const [res, docxPreview] = await Promise.all([
                    fetch(url),
                    import('docx-preview'),
                ]);

                if (cancelled) return;
                if (!res.ok) {
                    setError('Failed to download document');
                    setIsLoading(false);
                    return;
                }

                const blob = await res.blob();
                if (cancelled) return;

                const container = containerRef.current;
                if (!container || cancelled) return;

                container.innerHTML = '';

                await docxPreview.renderAsync(blob, container, undefined, {
                    inWrapper: true,
                    ignoreWidth: false,
                    ignoreHeight: true,
                    renderHeaders: true,
                    renderFooters: true,
                    renderFootnotes: true,
                    renderEndnotes: true,
                });

                if (!cancelled) setIsLoading(false);
            } catch {
                if (!cancelled) {
                    setError('Unable to render this document');
                    setIsLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [url]);

    if (error) {
        return (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-white/70">
                <AlertCircle className="h-8 w-8" />
                <p className="text-xs">{error}</p>
            </div>
        );
    }

    const canZoomIn = zoom < ZOOM_STEPS[ZOOM_STEPS.length - 1];
    const canZoomOut = zoom > ZOOM_STEPS[0];

    return (
        <div className="w-full h-full relative flex flex-col">
            {/* Zoom toolbar */}
            {!isLoading && (
                <TooltipProvider delayDuration={300}>
                    <div className="flex items-center justify-center gap-1 py-1.5 px-2 bg-[#3e4144] border-b border-white/10 shrink-0">
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-white/70 hover:text-white hover:bg-white/10 disabled:opacity-30"
                                    onClick={zoomOut}
                                    disabled={!canZoomOut}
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
                            {zoom}%
                        </button>

                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-white/70 hover:text-white hover:bg-white/10 disabled:opacity-30"
                                    onClick={zoomIn}
                                    disabled={!canZoomIn}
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
                                    className={`h-6 w-6 ml-1 ${zoom !== DEFAULT_ZOOM ? 'text-white/70 hover:text-white hover:bg-white/10' : 'invisible'}`}
                                    onClick={resetZoom}
                                    disabled={zoom === DEFAULT_ZOOM}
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
            )}

            {/* Document content */}
            <div className="flex-1 min-h-0 relative">
                {isLoading && (
                    <div className="absolute inset-0 flex items-center justify-center text-white/70 z-10">
                        <Loader2 className="h-6 w-6 animate-spin" />
                    </div>
                )}
                <div
                    ref={containerRef}
                    className="docx-viewer-container w-full h-full overflow-auto bg-[#525659]"
                    aria-label={fileName}
                    style={
                        {
                            '--docx-zoom': zoom / 100,
                        } as React.CSSProperties
                    }
                />
            </div>

            <style jsx global>{`
                .docx-viewer-container .docx-wrapper {
                    background: #525659;
                    padding: 16px;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                }
                .docx-viewer-container .docx-wrapper > section.docx {
                    background: white;
                    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
                    margin-bottom: 16px;
                    transform: scale(var(--docx-zoom, 1));
                    transform-origin: top center;
                }
            `}</style>
        </div>
    );
}
