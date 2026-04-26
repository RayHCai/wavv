'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import {
    ChevronRight,
    Loader2,
    Search,
    FileText,
    Database,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { phaseEntrance, collapseTransition, noMotion } from './chat-animations';
import { cn } from '@/lib/utils';

interface ReasoningBlockProps {
    text: string;
    /** Whether reasoning tokens are still arriving */
    isComplete: boolean;
    /** Total seconds the model spent thinking (shown in the toggle label). */
    thinkingDuration: number;
    reduceMotion?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Segment types                                                     */
/* ------------------------------------------------------------------ */

type Segment =
    | { kind: 'text'; content: string }
    | {
          kind: 'search-result';
          query: string;
          chunks: ChunkData[];
          numCandidates?: number;
      }
    | { kind: 'json'; data: unknown };

interface ChunkData {
    content?: string;
    score?: number;
    original_filename?: string;
    section_header?: string;
    page_number?: number;
    jurisdiction?: string;
    entity_name?: string;
    doc_type?: string;
    document_category?: string;
    [key: string]: unknown;
}

/* ------------------------------------------------------------------ */
/*  Parsing helpers                                                   */
/* ------------------------------------------------------------------ */

/** Try to extract a balanced JSON value starting at `str[0]`. */
function extractBalancedJson(
    str: string,
): { data: unknown; end: number } | null {
    const first = str[0];
    if (first !== '{' && first !== '[') return null;

    let depth = 0;
    let inStr = false;
    let esc = false;

    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (esc) {
            esc = false;
            continue;
        }
        if (ch === '\\' && inStr) {
            esc = true;
            continue;
        }
        if (ch === '"') {
            inStr = !inStr;
            continue;
        }
        if (inStr) continue;
        if (ch === '{' || ch === '[') depth++;
        if (ch === '}' || ch === ']') depth--;

        if (depth === 0) {
            const raw = str.slice(0, i + 1);
            try {
                return { data: JSON.parse(raw), end: i + 1 };
            } catch {
                return null;
            }
        }
    }
    return null;
}

/** Classify a parsed JSON value into a more specific segment type. */
function classifyJson(data: unknown): Segment {
    // Object with "query" + "chunks" → search result
    if (data && typeof data === 'object' && !Array.isArray(data)) {
        const obj = data as Record<string, unknown>;
        if ('query' in obj && 'chunks' in obj && Array.isArray(obj.chunks)) {
            const meta = obj.metadata as Record<string, unknown> | undefined;
            return {
                kind: 'search-result',
                query: String(obj.query),
                chunks: obj.chunks as ChunkData[],
                numCandidates: meta?.num_candidates as number | undefined,
            };
        }
    }

    // Content-block array: [{type:'text', text:'...'}] — unwrap
    if (
        Array.isArray(data) &&
        data.length > 0 &&
        data[0]?.type === 'text' &&
        typeof data[0]?.text === 'string'
    ) {
        const inner = data
            .map((b: Record<string, unknown>) => (b.text as string) || '')
            .join('\n');
        try {
            return classifyJson(JSON.parse(inner));
        } catch {
            return { kind: 'text', content: inner };
        }
    }

    return { kind: 'json', data };
}

/** Split reasoning text into typed segments. */
function parseReasoning(text: string): Segment[] {
    const segments: Segment[] = [];
    let pos = 0;

    while (pos < text.length) {
        // Find next potential JSON opening
        let nextJson = -1;
        for (let i = pos; i < text.length; i++) {
            if (text[i] === '{' || text[i] === '[') {
                nextJson = i;
                break;
            }
        }

        if (nextJson === -1) {
            pushText(segments, text.slice(pos));
            break;
        }

        if (nextJson > pos) {
            pushText(segments, text.slice(pos, nextJson));
        }

        const result = extractBalancedJson(text.slice(nextJson));
        if (result) {
            segments.push(classifyJson(result.data));
            pos = nextJson + result.end;
        } else {
            // Not valid / incomplete JSON — treat as plain text
            pushText(segments, text[nextJson]);
            pos = nextJson + 1;
        }
    }

    return segments;
}

/** Append text to the last text-segment or create a new one. */
function pushText(segments: Segment[], content: string) {
    if (!content) return;
    const last = segments[segments.length - 1];
    if (last?.kind === 'text') {
        last.content += content;
    } else {
        segments.push({ kind: 'text', content });
    }
}

/* ------------------------------------------------------------------ */
/*  Segment renderers                                                 */
/* ------------------------------------------------------------------ */

function SearchResultView({
    query,
    chunks,
}: {
    query: string;
    chunks: ChunkData[];
    numCandidates?: number;
}) {
    return (
        <div className="space-y-1">
            <div className="flex items-center gap-1.5">
                <Search className="h-3 w-3 text-gray-500 shrink-0" />
                <span className="font-sans text-[8px] font-medium text-gray-700">
                    Searched: &ldquo;{query}&rdquo;
                </span>
                <span className="text-[10px] text-gray-500">
                    ({chunks.length} result{chunks.length !== 1 ? 's' : ''})
                </span>
            </div>

            {chunks.map((chunk, i) => (
                <div
                    key={i}
                    className="ml-4 rounded-md bg-gray-50 border border-gray-100 px-2.5 py-1.5 space-y-0.5"
                >
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <FileText className="h-3 w-3 text-gray-500 shrink-0" />
                        {chunk.original_filename && (
                            <span className="font-sans text-[10px] font-medium text-gray-700 truncate max-w-[200px]">
                                {chunk.original_filename}
                            </span>
                        )}
                        {chunk.doc_type && (
                            <span className="inline-flex rounded-full bg-blue-50 px-1.5 py-0.5 text-[9px] text-blue-600">
                                {chunk.doc_type}
                            </span>
                        )}
                        {chunk.jurisdiction && (
                            <span className="inline-flex rounded-full bg-purple-50 px-1.5 py-0.5 text-[9px] text-purple-600">
                                {chunk.jurisdiction}
                            </span>
                        )}
                        {chunk.entity_name && (
                            <span className="inline-flex rounded-full bg-green-50 px-1.5 py-0.5 text-[9px] text-green-600">
                                {chunk.entity_name}
                            </span>
                        )}
                        {chunk.score !== null && chunk.score !== undefined && (
                            <span className="ml-auto text-[9px] text-gray-500">
                                score: {chunk.score.toFixed(2)}
                            </span>
                        )}
                    </div>
                    {chunk.content && (
                        <p className="font-sans text-[10px] leading-snug text-gray-500 line-clamp-2">
                            {chunk.content}
                        </p>
                    )}
                    {chunk.page_number !== null &&
                        chunk.page_number !== undefined && (
                            <span className="text-[9px] text-gray-500">
                                p. {chunk.page_number}
                                {chunk.section_header
                                    ? ` · ${chunk.section_header}`
                                    : ''}
                            </span>
                        )}
                </div>
            ))}
        </div>
    );
}

function GenericJsonView({ data }: { data: unknown }) {
    const [showRaw, setShowRaw] = useState(false);

    const summary = useMemo(() => {
        if (Array.isArray(data)) return `Array (${data.length} items)`;
        if (data && typeof data === 'object') {
            const keys = Object.keys(data as object);
            return `{ ${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''} }`;
        }
        return String(data);
    }, [data]);

    return (
        <div className="space-y-0.5">
            <button
                type="button"
                onClick={() => setShowRaw((v) => !v)}
                className="flex items-center gap-1 text-[10px] text-gray-500 hover:text-gray-700 transition-colors cursor-pointer"
            >
                <Database className="h-2.5 w-2.5 shrink-0" />
                <span className="font-mono">{summary}</span>
                <ChevronRight
                    className={cn(
                        'h-2.5 w-2.5 transition-transform',
                        showRaw && 'rotate-90',
                    )}
                />
            </button>
            {showRaw && (
                <pre className="ml-3 whitespace-pre-wrap break-words rounded bg-gray-50 border border-gray-100 p-1.5 font-mono text-[9px] leading-snug text-gray-500 max-h-32 overflow-y-auto">
                    {JSON.stringify(data, null, 2)}
                </pre>
            )}
        </div>
    );
}

/* ------------------------------------------------------------------ */
/*  Main component                                                    */
/* ------------------------------------------------------------------ */

export function ReasoningBlock({
    text,
    isComplete,
    thinkingDuration,
    reduceMotion = false,
}: ReasoningBlockProps) {
    const [expanded, setExpanded] = useState(true);
    const wasCompleteRef = useRef(false);
    const entrance = reduceMotion ? noMotion : phaseEntrance;
    const textEndRef = useRef<HTMLDivElement>(null);

    const segments = useMemo(() => parseReasoning(text), [text]);

    // Auto-collapse after reasoning finishes
    useEffect(() => {
        if (isComplete && !wasCompleteRef.current) {
            wasCompleteRef.current = true;
            const timer = setTimeout(() => setExpanded(false), 500);
            return () => clearTimeout(timer);
        }
    }, [isComplete]);

    // Auto-scroll the reasoning text to bottom while streaming
    useEffect(() => {
        if (!isComplete && expanded && textEndRef.current) {
            textEndRef.current.scrollIntoView({ block: 'nearest' });
        }
    }, [text, isComplete, expanded]);

    const label =
        isComplete && thinkingDuration > 0
            ? `Thought for ${thinkingDuration}s`
            : 'Thinking...';

    return (
        <motion.div {...entrance} className="min-w-0 w-full">
            <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className={cn(
                    'group inline-flex items-center gap-1 py-0.5 px-2 rounded-sm transition-colors duration-150 cursor-pointer',
                    'bg-gray-100 hover:bg-gray-100/80',
                )}
            >
                {!isComplete && (
                    <Loader2 className="h-3 w-3 text-gray-500 animate-spin" />
                )}
                <span className="font-sans text-xs font-medium text-gray-500">
                    {label}
                </span>
                <motion.span
                    animate={{ rotate: expanded ? 90 : 0 }}
                    transition={{ duration: 0.15 }}
                    className="inline-flex"
                >
                    <ChevronRight className="h-3 w-3 text-gray-500" />
                </motion.span>
            </button>

            <AnimatePresence initial={false}>
                {expanded && (
                    <motion.div
                        initial={
                            reduceMotion ? false : { height: 0, opacity: 0 }
                        }
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={collapseTransition}
                        style={{ overflow: 'hidden' }}
                    >
                        <div
                            className={cn(
                                'pl-3 ml-1 border-l-2 border-gray-300 max-h-48 overflow-y-auto mt-1.5 space-y-2 min-w-0',
                                !isComplete && 'reasoning-shimmer',
                            )}
                        >
                            {segments.map((seg, i) => {
                                switch (seg.kind) {
                                    case 'text':
                                        return (
                                            <p
                                                key={i}
                                                className="whitespace-pre-wrap break-words [word-break:break-word] font-sans text-[10px] leading-normal text-gray-600"
                                            >
                                                {seg.content}
                                            </p>
                                        );
                                    case 'search-result':
                                        return (
                                            <SearchResultView
                                                key={i}
                                                query={seg.query}
                                                chunks={seg.chunks}
                                                numCandidates={
                                                    seg.numCandidates
                                                }
                                            />
                                        );
                                    case 'json':
                                        return (
                                            <GenericJsonView
                                                key={i}
                                                data={seg.data}
                                            />
                                        );
                                }
                            })}
                            <div ref={textEndRef} />
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    );
}
