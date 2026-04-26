'use client';

import { useState, useEffect, useRef } from 'react';
import { Loader2, AlertCircle } from 'lucide-react';

interface DocxViewerProps {
    url: string;
    fileName: string;
}

export function DocxViewer({ url, fileName }: DocxViewerProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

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

    return (
        <div className="w-full h-full relative flex flex-col">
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
                }
            `}</style>
        </div>
    );
}
