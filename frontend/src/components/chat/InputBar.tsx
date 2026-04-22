'use client';

import { ArrowUp, Globe, Loader2, Plus, Building2, Square } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface InputBarProps {
    input: string;
    setInput: (v: string) => void;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    fileInputRef: React.RefObject<HTMLInputElement | null>;
    externalSearch: boolean;
    setExternalSearch: (v: boolean) => void;
    firmKnowledge: boolean;
    setFirmKnowledge: (v: boolean) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
    onSend: () => void;
    /** Interrupt the currently running task. Shown as a Stop button when `isRunning`. */
    onStop: () => void;
    /** Whether there's a task streaming right now. Swaps Send -> Stop. */
    isRunning: boolean;
    disabled: boolean;
}

/**
 * Shared input row. Extracted because it renders in two places: the empty
 * state (centered) and the bottom of the message list (anchored).
 */
export function InputBar({
    input,
    setInput,
    textareaRef,
    fileInputRef,
    externalSearch,
    setExternalSearch,
    firmKnowledge,
    setFirmKnowledge,
    onKeyDown,
    onSend,
    onStop,
    isRunning,
    disabled,
}: InputBarProps) {
    return (
        <div className="bg-white border border-gray-200 rounded-3xl px-3 py-1.5 shadow-[0_1px_6px_rgba(0,0,0,0.06)] focus-within:border-gray-300 focus-within:shadow-[0_1px_8px_rgba(0,0,0,0.1)] transition-all">
            <div className="flex items-end gap-2">
                {/* Plus button for file attachment */}
                <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="shrink-0 h-7 w-7 rounded-full flex items-center justify-center text-dashboard-text-muted hover:bg-gray-100 hover:text-dashboard-text-body transition-colors mb-0.5 cursor-pointer"
                >
                    <Plus className="h-4 w-4" />
                </button>
                <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder="Reply to Wavv..."
                    disabled={disabled}
                    rows={1}
                    className="flex-1 min-h-7 max-h-28 resize-none bg-transparent border-0 font-sans text-[13px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted/60 focus:outline-none focus:ring-0 overflow-y-auto py-1.5"
                />
                {isRunning ? (
                    <Button
                        onClick={onStop}
                        size="icon"
                        aria-label="Stop"
                        className="shrink-0 h-7 w-7 rounded-full bg-dashboard-text-primary text-white hover:bg-dashboard-text-body mb-0.5 cursor-pointer"
                    >
                        <Square className="h-3 w-3 fill-current" />
                    </Button>
                ) : (
                    <Button
                        onClick={onSend}
                        size="icon"
                        disabled={!input.trim() || disabled}
                        className="shrink-0 h-7 w-7 rounded-full bg-dashboard-text-primary text-white hover:bg-dashboard-text-body disabled:opacity-30 mb-0.5 cursor-pointer"
                    >
                        {disabled ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <ArrowUp className="h-3.5 w-3.5" />
                        )}
                    </Button>
                )}
            </div>
            <div className="flex items-center gap-1.5 pt-1 pb-0.5 pl-9">
                <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                            toast.info(
                                `File "${file.name}" selected — file upload coming soon`,
                            );
                        }
                        e.target.value = '';
                    }}
                />
                <button
                    type="button"
                    onClick={() => setFirmKnowledge(!firmKnowledge)}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                        firmKnowledge
                            ? 'border-(--accent) bg-(--accent) text-white'
                            : 'border-gray-200 text-dashboard-text-muted hover:bg-gray-50 hover:text-dashboard-text-body',
                    )}
                >
                    <Building2 className="h-3 w-3" />
                    Firm Knowledge
                </button>
                <button
                    type="button"
                    onClick={() => setExternalSearch(!externalSearch)}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                        externalSearch
                            ? 'border-(--accent) bg-(--accent) text-white'
                            : 'border-gray-200 text-dashboard-text-muted hover:bg-gray-50 hover:text-dashboard-text-body',
                    )}
                >
                    <Globe className="h-3 w-3" />
                    Web Search
                </button>
            </div>
        </div>
    );
}
