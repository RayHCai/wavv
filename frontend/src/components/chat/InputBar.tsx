'use client';

import {
    Send,
    Globe,
    Loader2,
    Paperclip,
    Building2,
    Square,
} from 'lucide-react';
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
        <div className="bg-accent-subtle/50 border border-dashboard-border rounded-lg px-2 py-0.5 focus-within:border-(--accent) transition-colors">
            <div className="flex items-end gap-1.5">
                <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder="Ask me anything..."
                    disabled={disabled}
                    rows={1}
                    className="flex-1 min-h-6 max-h-24 resize-none bg-transparent border-0 font-sans text-[12px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:ring-0 overflow-y-auto py-1"
                />
                {isRunning ? (
                    <Button
                        onClick={onStop}
                        size="icon"
                        aria-label="Stop"
                        className="shrink-0 h-6 w-6 rounded-full bg-(--accent) text-white hover:bg-accent-light cursor-pointer"
                    >
                        <Square className="h-3 w-3 fill-current" />
                    </Button>
                ) : (
                    <Button
                        onClick={onSend}
                        size="icon"
                        disabled={!input.trim() || disabled}
                        className="shrink-0 h-6 w-6 rounded-full bg-(--accent) text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                    >
                        {disabled ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                            <Send className="h-3 w-3" />
                        )}
                    </Button>
                )}
            </div>
            <div className="flex items-center gap-1.5 pt-0.5 pb-1">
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
                    onClick={() => fileInputRef.current?.click()}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                        'border-dashboard-border text-dashboard-text-muted hover:bg-accent-subtle hover:text-dashboard-text-body',
                    )}
                >
                    <Paperclip className="h-2.5 w-2.5" />
                    Files
                </button>
                <button
                    type="button"
                    onClick={() => setFirmKnowledge(!firmKnowledge)}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                        firmKnowledge
                            ? 'border-(--accent) bg-(--accent) text-white'
                            : 'border-dashboard-border text-dashboard-text-muted hover:bg-accent-subtle hover:text-dashboard-text-body',
                    )}
                >
                    <Building2 className="h-2.5 w-2.5" />
                    Firm Knowledge
                </button>
                <button
                    type="button"
                    onClick={() => setExternalSearch(!externalSearch)}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                        externalSearch
                            ? 'border-(--accent) bg-(--accent) text-white'
                            : 'border-dashboard-border text-dashboard-text-muted hover:bg-accent-subtle hover:text-dashboard-text-body',
                    )}
                >
                    <Globe className="h-2.5 w-2.5" />
                    Web Search
                </button>
            </div>
        </div>
    );
}
