'use client';

import { ArrowUp, Loader2, Plus, Square } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export interface InputBarProps {
    input: string;
    setInput: (v: string) => void;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    fileInputRef: React.RefObject<HTMLInputElement | null>;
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
    onKeyDown,
    onSend,
    onStop,
    isRunning,
    disabled,
}: InputBarProps) {
    return (
        <div className="bg-white border border-gray-200 rounded-sm px-2 py-1 focus-within:border-gray-300 transition-all">
            <div className="flex items-end gap-2">
                {/* Plus button for file attachment */}
                <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="shrink-0 h-6 w-6 rounded-sm flex items-center justify-center text-gray-500 hover:bg-gray-100 hover:text-gray-700 transition-colors mb-0.5 cursor-pointer"
                >
                    <Plus className="h-4 w-4" />
                </button>
                <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder="How can I help you today?"
                    disabled={disabled}
                    rows={1}
                    className="flex-1 min-h-7 max-h-28 resize-none bg-transparent border-0 font-sans text-sm leading-snug text-gray-700 placeholder:text-sm placeholder:text-gray-400 focus:outline-none focus:ring-0 overflow-y-auto py-1.5"
                />
                {isRunning ? (
                    <Button
                        onClick={onStop}
                        size="icon"
                        aria-label="Stop"
                        className="shrink-0 h-6 w-6 rounded-sm bg-gray-800 text-white hover:bg-gray-700 mb-0.5 cursor-pointer"
                    >
                        <Square className="h-3 w-3 fill-current" />
                    </Button>
                ) : (
                    <Button
                        onClick={onSend}
                        size="icon"
                        disabled={!input.trim() || disabled}
                        className="shrink-0 h-6 w-6 rounded-sm bg-gray-800 text-white hover:bg-gray-700 disabled:opacity-30 mb-0.5 cursor-pointer"
                    >
                        {disabled ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <ArrowUp className="h-3.5 w-3.5" />
                        )}
                    </Button>
                )}
            </div>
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
        </div>
    );
}
