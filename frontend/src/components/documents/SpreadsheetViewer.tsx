'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Loader2, AlertCircle, FileSpreadsheet } from 'lucide-react';
import { documentApi } from '@/lib/api';
import { type CitationLocation } from '@/contexts/DocumentViewerContext';

const ROW_HEIGHT = 21;
const MIN_COL_WIDTH = 45;
const MAX_COL_WIDTH = 225;
const ROW_NUM_WIDTH = 36;

interface SpreadsheetViewerProps {
    url: string;
    fileName: string;
    documentId: string;
    citationLocation?: CitationLocation | null;
    sharepointWebUrl?: string | null;
}

interface SheetData {
    name: string;
    rows: (string | number | boolean | null)[][];
    colCount: number;
}

function calculateColumnWidths(
    rows: (string | number | boolean | null)[][],
    colCount: number,
): number[] {
    const widths: number[] = [];
    const sampleSize = Math.min(rows.length, 100);

    for (let ci = 0; ci < colCount; ci++) {
        let maxLen = 0;
        for (let ri = 0; ri < sampleSize; ri++) {
            const val = rows[ri]?.[ci];
            const len =
                val !== null && val !== undefined ? String(val).length : 0;
            maxLen = Math.max(maxLen, len);
        }
        widths.push(
            Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, maxLen * 7.5 + 20)),
        );
    }
    return widths;
}

export function SpreadsheetViewer({
    url,
    fileName,
    documentId,
    citationLocation,
    sharepointWebUrl,
}: SpreadsheetViewerProps) {
    const { getToken } = useAuth();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [sheets, setSheets] = useState<SheetData[]>([]);
    const [activeSheetIndex, setActiveSheetIndex] = useState(0);
    const [truncated, setTruncated] = useState(false);
    const [loadingFull, setLoadingFull] = useState(false);
    const [highlightedRow, setHighlightedRow] = useState<number | null>(null);
    const [pendingScrollToRow, setPendingScrollToRow] = useState<number | null>(
        null,
    );
    const scrollRef = useRef<HTMLDivElement>(null);
    const headerRef = useRef<HTMLDivElement>(null);

    // ── Effect 1: Initial load (server preview → client-side fallback) ──
    useEffect(() => {
        let cancelled = false;

        async function load() {
            setLoading(true);
            setError(null);
            setTruncated(false);

            try {
                // Try server-side preview first (faster — cached, no full download)
                let resolved = false;
                try {
                    const token = await getToken();
                    if (token) {
                        const previewRes =
                            await documentApi.getSpreadsheetPreview(
                                token,
                                documentId,
                            );
                        if (!cancelled && previewRes.data?.sheets?.length) {
                            setSheets(previewRes.data.sheets);
                            setTruncated(previewRes.data.truncated ?? false);
                            resolved = true;
                        }
                    }
                } catch {
                    // Server preview unavailable — fall back to client-side
                }

                if (cancelled) return;

                if (resolved) {
                    setLoading(false);
                    return;
                }

                // Client-side fallback: download from S3 and parse in-browser
                const response = await fetch(url);
                if (!response.ok) throw new Error('Failed to download file');

                const buffer = await response.arrayBuffer();
                const XLSX = await import('xlsx');
                const workbook = XLSX.read(buffer, { type: 'array' });

                if (cancelled) return;

                const parsedSheets: SheetData[] = workbook.SheetNames.map(
                    (name) => {
                        const ws = workbook.Sheets[name];
                        const rows = XLSX.utils.sheet_to_json<
                            (string | number | boolean | null)[]
                        >(ws, { header: 1, defval: null });
                        const colCount = rows.reduce(
                            (max, row) => Math.max(max, row.length),
                            0,
                        );
                        return { name, rows, colCount };
                    },
                );

                setSheets(parsedSheets);
            } catch (e) {
                if (!cancelled) {
                    setError(
                        e instanceof Error
                            ? e.message
                            : 'Failed to load spreadsheet',
                    );
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }

        load();
        return () => {
            cancelled = true;
        };
    }, [url, documentId, getToken]);

    // ── Effect 2: Background load full data when preview is truncated ──
    useEffect(() => {
        if (!truncated) return;
        let cancelled = false;

        async function loadFull() {
            setLoadingFull(true);
            try {
                const response = await fetch(url);
                if (!response.ok) return;

                const buffer = await response.arrayBuffer();
                const XLSX = await import('xlsx');
                const workbook = XLSX.read(buffer, { type: 'array' });

                if (cancelled) return;

                const parsedSheets: SheetData[] = workbook.SheetNames.map(
                    (name) => {
                        const ws = workbook.Sheets[name];
                        const rows = XLSX.utils.sheet_to_json<
                            (string | number | boolean | null)[]
                        >(ws, { header: 1, defval: null });
                        const colCount = rows.reduce(
                            (max, row) => Math.max(max, row.length),
                            0,
                        );
                        return { name, rows, colCount };
                    },
                );

                setSheets(parsedSheets);
                setTruncated(false);
            } catch {
                // Silently fail — preview is still usable
            } finally {
                if (!cancelled) setLoadingFull(false);
            }
        }

        loadFull();
        return () => {
            cancelled = true;
        };
    }, [truncated, url]);

    // ── Effect 3: Citation location → switch sheet + find row ──
    useEffect(() => {
        if (!citationLocation || !sheets.length) return;

        let targetSheetIndex = activeSheetIndex;

        // Use pageNumber to pick the sheet (1-indexed)
        if (
            citationLocation.pageNumber !== null &&
            citationLocation.pageNumber !== undefined
        ) {
            targetSheetIndex = Math.max(
                0,
                Math.min(citationLocation.pageNumber - 1, sheets.length - 1),
            );
            if (targetSheetIndex !== activeSheetIndex) {
                setActiveSheetIndex(targetSheetIndex);
            }
        }

        // Search for snippet text in the target sheet and scroll there
        if (citationLocation.snippet) {
            const sheet = sheets[targetSheetIndex];
            if (!sheet) return;
            const snippetLower = citationLocation.snippet.toLowerCase();

            for (let ri = 1; ri < sheet.rows.length; ri++) {
                const row = sheet.rows[ri];
                const found = row.some(
                    (cell) =>
                        cell !== null &&
                        cell !== undefined &&
                        String(cell).toLowerCase().includes(snippetLower),
                );
                if (found) {
                    const dataIndex = ri - 1; // offset for header row
                    setPendingScrollToRow(dataIndex);
                    setHighlightedRow(dataIndex);
                    return;
                }
            }
        }
    }, [citationLocation, sheets]);

    // ── Derived data ──
    const activeSheet = sheets[activeSheetIndex] ?? null;
    const headerRow = activeSheet ? (activeSheet.rows[0] ?? []) : [];
    const dataRows = activeSheet ? activeSheet.rows.slice(1) : [];

    const colWidths = useMemo(() => {
        if (!activeSheet) return [];
        return calculateColumnWidths(activeSheet.rows, activeSheet.colCount);
    }, [activeSheet]);

    const totalWidth = useMemo(
        () => ROW_NUM_WIDTH + colWidths.reduce((sum, w) => sum + w, 0),
        [colWidths],
    );

    const rowVirtualizer = useVirtualizer({
        count: dataRows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => ROW_HEIGHT,
        overscan: 30,
    });

    // ── Effect 4: Execute pending scroll after virtualizer updates ──
    useEffect(() => {
        if (pendingScrollToRow === null) return;
        const timer = setTimeout(() => {
            rowVirtualizer.scrollToIndex(pendingScrollToRow, {
                align: 'center',
            });
            setPendingScrollToRow(null);
        }, 100);
        return () => clearTimeout(timer);
    }, [pendingScrollToRow, rowVirtualizer]);

    const handleBodyScroll = useCallback(() => {
        if (headerRef.current && scrollRef.current) {
            headerRef.current.scrollLeft = scrollRef.current.scrollLeft;
        }
        // Clear highlight when user scrolls manually
        if (highlightedRow !== null) {
            setHighlightedRow(null);
        }
    }, [highlightedRow]);

    // ── Render states ──

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center h-full gap-3 bg-white">
                <Loader2 className="h-8 w-8 animate-spin text-[var(--accent-500)]" />
                <p className="text-sm text-gray-500">
                    Loading spreadsheet&hellip;
                </p>
            </div>
        );
    }

    if (error || !activeSheet) {
        return (
            <div className="flex flex-col items-center justify-center h-full gap-3 bg-white">
                <AlertCircle className="h-8 w-8 text-red-400" />
                <p className="text-sm text-gray-600">
                    {error || 'No data found'}
                </p>
                {sharepointWebUrl && (
                    <button
                        type="button"
                        onClick={() =>
                            window.open(
                                sharepointWebUrl,
                                '_blank',
                                'noopener,noreferrer',
                            )
                        }
                        className="text-xs text-[var(--accent-500)] hover:underline font-medium"
                    >
                        Open in SharePoint
                    </button>
                )}
            </div>
        );
    }

    return (
        <div className="flex flex-col h-full bg-white">
            {/* Sheet tabs */}
            {sheets.length > 1 && (
                <div className="flex border-b border-gray-200 bg-gray-50 overflow-x-auto shrink-0">
                    {sheets.map((sheet, i) => (
                        <button
                            key={sheet.name}
                            type="button"
                            onClick={() => {
                                setActiveSheetIndex(i);
                                setHighlightedRow(null);
                            }}
                            className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                                i === activeSheetIndex
                                    ? 'border-[var(--accent-500)] text-[var(--accent-500)] bg-white'
                                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                            }`}
                        >
                            {sheet.name}
                        </button>
                    ))}
                </div>
            )}

            {/* Sticky header — scrolls horizontally in sync with body */}
            <div
                ref={headerRef}
                className="overflow-hidden border-b border-gray-300 bg-gray-100 shrink-0"
            >
                <div className="flex" style={{ minWidth: totalWidth }}>
                    <div
                        className="shrink-0 px-1.5 py-1 text-[10px] text-gray-400 text-center border-r border-gray-300 font-medium flex items-center justify-center"
                        style={{ width: ROW_NUM_WIDTH, height: ROW_HEIGHT }}
                    >
                        #
                    </div>
                    {Array.from({ length: activeSheet.colCount }, (_, ci) => (
                        <div
                            key={ci}
                            className="shrink-0 px-2 text-[11px] font-semibold text-gray-700 border-r border-gray-200 truncate flex items-center"
                            style={{
                                width: colWidths[ci],
                                height: ROW_HEIGHT,
                            }}
                            title={
                                headerRow[ci] !== null &&
                                headerRow[ci] !== undefined
                                    ? String(headerRow[ci])
                                    : ''
                            }
                        >
                            {headerRow[ci] !== null &&
                            headerRow[ci] !== undefined
                                ? String(headerRow[ci])
                                : ''}
                        </div>
                    ))}
                </div>
            </div>

            {/* Virtualized body */}
            <div
                ref={scrollRef}
                className="flex-1 overflow-auto min-h-0"
                onScroll={handleBodyScroll}
            >
                <div
                    style={{
                        height: rowVirtualizer.getTotalSize(),
                        minWidth: totalWidth,
                        position: 'relative',
                    }}
                >
                    {rowVirtualizer.getVirtualItems().map((vRow) => {
                        const row = dataRows[vRow.index];
                        const isHighlighted = vRow.index === highlightedRow;
                        return (
                            <div
                                key={vRow.index}
                                className={`flex absolute left-0 ${
                                    isHighlighted
                                        ? 'bg-amber-100 ring-1 ring-inset ring-amber-300'
                                        : vRow.index % 2 === 0
                                          ? 'bg-white'
                                          : 'bg-gray-50/60'
                                } hover:bg-blue-50/50`}
                                style={{
                                    height: vRow.size,
                                    transform: `translateY(${vRow.start}px)`,
                                    width: totalWidth,
                                }}
                            >
                                <div
                                    className="shrink-0 px-1.5 flex items-center justify-center text-[10px] text-gray-400 border-r border-gray-200"
                                    style={{ width: ROW_NUM_WIDTH }}
                                >
                                    {vRow.index + 2}
                                </div>
                                {Array.from(
                                    { length: activeSheet.colCount },
                                    (_, ci) => (
                                        <div
                                            key={ci}
                                            className="shrink-0 px-2 flex items-center text-[11px] text-gray-700 border-r border-gray-100 truncate"
                                            style={{ width: colWidths[ci] }}
                                            title={
                                                row?.[ci] !== null &&
                                                row?.[ci] !== undefined
                                                    ? String(row[ci])
                                                    : ''
                                            }
                                        >
                                            {row?.[ci] !== null &&
                                            row?.[ci] !== undefined
                                                ? String(row[ci])
                                                : ''}
                                        </div>
                                    ),
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Footer */}
            <div className="border-t border-gray-200 bg-gray-50 px-3 py-1 text-[10px] text-gray-500 shrink-0 flex items-center justify-between">
                <span>
                    {activeSheet.rows.length.toLocaleString()} rows &times;{' '}
                    {activeSheet.colCount} columns
                    {truncated && (
                        <span className="ml-1 text-amber-600">(preview)</span>
                    )}
                    {loadingFull && (
                        <span className="ml-1 text-blue-500 inline-flex items-center gap-1">
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                            Loading full data&hellip;
                        </span>
                    )}
                </span>
                <span className="flex items-center gap-1">
                    <FileSpreadsheet className="h-3 w-3" />
                    {fileName}
                </span>
            </div>
        </div>
    );
}
