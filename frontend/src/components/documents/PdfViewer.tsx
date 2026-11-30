'use client';

import { useState, useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38';

interface PdfViewerProps {
    url: string;
    pageNumber?: number | null;
    zoom?: number;
}

/* ---------- singleton: load pdf.js once from CDN at runtime ---------- */

let pdfjsPromise: Promise<Record<string, any>> | null = null;

function getPdfJs() {
    if (!pdfjsPromise) {
        pdfjsPromise = import(
            /* webpackIgnore: true */ `${PDFJS_CDN}/pdf.min.mjs`
        )
            .then((lib) => {
                lib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN}/pdf.worker.min.mjs`;
                return lib;
            })
            .catch((err) => {
                pdfjsPromise = null; // allow retry on next open
                throw err;
            });
    }
    return pdfjsPromise;
}

/* -------------------------------------------------------------------- */

export function PdfViewer({ url, pageNumber, zoom = 1 }: PdfViewerProps) {
    const rootRef = useRef<HTMLDivElement>(null);
    const pagesRef = useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [naturalSize, setNaturalSize] = useState({ w: 0, h: 0 });

    // Load + render all pages when the URL changes
    useEffect(() => {
        let cancelled = false;
        const container = pagesRef.current;
        if (!container || !url) return;

        setLoading(true);
        setError(null);
        setNaturalSize({ w: 0, h: 0 });
        container.innerHTML = '';

        (async () => {
            try {
                const pdfjs = await getPdfJs();
                if (cancelled) return;

                const pdf = await pdfjs.getDocument(url).promise;
                if (cancelled) return;

                // Measure available width from the root wrapper
                const availableWidth = rootRef.current?.clientWidth || 600;

                for (let i = 1; i <= pdf.numPages; i++) {
                    if (cancelled) return;

                    const page = await pdf.getPage(i);
                    const base = page.getViewport({ scale: 1 });
                    const scale = (availableWidth - 16) / base.width;
                    const viewport = page.getViewport({
                        scale: Math.max(scale, 0.5),
                    });

                    const dpr = window.devicePixelRatio || 1;
                    const canvas = document.createElement('canvas');
                    canvas.width = viewport.width * dpr;
                    canvas.height = viewport.height * dpr;
                    canvas.style.width = `${viewport.width}px`;
                    canvas.style.height = `${viewport.height}px`;
                    canvas.style.display = 'block';

                    const wrapper = document.createElement('div');
                    wrapper.className = 'mb-2 flex justify-center';
                    wrapper.dataset.pageNumber = String(i);
                    wrapper.appendChild(canvas);
                    container.appendChild(wrapper);

                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                        ctx.scale(dpr, dpr);
                        await page.render({ canvasContext: ctx, viewport })
                            .promise;
                    }
                }

                if (!cancelled) {
                    setNaturalSize({
                        w: container.scrollWidth,
                        h: container.scrollHeight,
                    });
                    setLoading(false);
                }
            } catch {
                if (!cancelled) {
                    setError('Failed to load PDF');
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [url]);

    // Scroll to the cited page
    useEffect(() => {
        if (loading || !pageNumber) return;
        const el = pagesRef.current?.querySelector(
            `[data-page-number="${pageNumber}"]`,
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, [loading, pageNumber]);

    return (
        <div ref={rootRef}>
            {loading && (
                <div className="flex items-center justify-center h-64">
                    <Loader2 className="h-6 w-6 animate-spin text-white/70" />
                </div>
            )}
            {error && (
                <div className="flex items-center justify-center h-64 text-white/70 text-sm">
                    {error}
                </div>
            )}
            <div
                style={{
                    width: naturalSize.w > 0 ? naturalSize.w * zoom : undefined,
                    height:
                        naturalSize.h > 0 ? naturalSize.h * zoom : undefined,
                }}
            >
                <div
                    ref={pagesRef}
                    className="p-2"
                    style={{
                        transform: `scale(${zoom})`,
                        transformOrigin: 'top left',
                    }}
                />
            </div>
        </div>
    );
}
