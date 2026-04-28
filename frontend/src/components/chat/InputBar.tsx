'use client';

import {
    ArrowUp,
    CornerDownLeft,
    Eye,
    EyeOff,
    FileText,
    Loader2,
    Plus,
    Square,
    X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    DocumentAttachment,
    type AttachedDocument,
} from '@/components/documents/DocumentAttachment';

export type { AttachedDocument } from '@/components/documents/DocumentAttachment';

export interface ScopeTag {
    id: string;
    label: string;
    /** Optional single-letter icon for the pill */
    icon?: string;
    /** Accent color for the icon circle */
    iconColor?: string;
}

export interface InputBarProps {
    input: string;
    setInput: (v: string) => void;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
    onSend: () => void;
    /** Interrupt the currently running task. Shown as a Stop button when `isRunning`. */
    onStop: () => void;
    /** Whether there's a task streaming right now. Swaps Send -> Stop. */
    isRunning: boolean;
    disabled: boolean;
    placeholder?: string;
    /** Scope tags shown above the input */
    scopeTags?: ScopeTag[];
    onRemoveScopeTag?: (id: string) => void;
    onAddScope?: () => void;
    /** Whether page context is enabled (controls eye icon state) */
    contextEnabled?: boolean;
    /** Toggle page context on/off */
    onToggleContext?: () => void;
    /** Attached documents for the current message */
    attachedDocuments?: AttachedDocument[];
    onAttachDocument?: (doc: AttachedDocument) => void;
    onRemoveDocument?: (documentId: string) => void;
}

/**
 * Shared input row with scope pills, document attachment, input field, and action hints.
 */
export function InputBar({
    input,
    setInput,
    textareaRef,
    onKeyDown,
    onSend,
    onStop,
    isRunning,
    disabled,
    placeholder = 'Ask a follow-up...',
    scopeTags = [],
    onRemoveScopeTag,
    onAddScope,
    contextEnabled,
    onToggleContext,
    attachedDocuments = [],
    onAttachDocument,
    onRemoveDocument,
}: InputBarProps) {
    return (
        <div className="space-y-2">
            {/* Scope tags */}
            {(scopeTags.length > 0 || onAddScope) && (
                <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-meta text-gray-400">Scope:</span>
                    {scopeTags.map((tag) => (
                        <span
                            key={tag.id}
                            className={`inline-flex items-center gap-1 rounded-sm border pl-1 pr-0.5 py-0.5 text-[11px] font-medium transition-colors ${contextEnabled === false ? 'border-gray-200 bg-gray-50 text-gray-400 line-through' : 'border-gray-200 bg-gray-50 text-gray-700'}`}
                        >
                            {tag.icon && (
                                <span
                                    className="h-3.5 w-3.5 rounded-xs flex items-center justify-center text-[8px] font-bold text-white shrink-0"
                                    style={{
                                        backgroundColor:
                                            contextEnabled === false
                                                ? '#9ca3af'
                                                : tag.iconColor || '#b22424',
                                    }}
                                >
                                    {tag.icon}
                                </span>
                            )}
                            {tag.label}
                            {onToggleContext && (
                                <button
                                    type="button"
                                    onClick={onToggleContext}
                                    className={`h-3.5 w-3.5 rounded-xs flex items-center justify-center transition-colors ${contextEnabled === false ? 'text-gray-400 hover:text-gray-600 hover:bg-gray-200' : 'text-gray-400 hover:text-gray-600 hover:bg-gray-200'}`}
                                    title={
                                        contextEnabled === false
                                            ? 'Enable page context'
                                            : 'Disable page context'
                                    }
                                >
                                    {contextEnabled === false ? (
                                        <EyeOff className="h-2.5 w-2.5" />
                                    ) : (
                                        <Eye className="h-2.5 w-2.5" />
                                    )}
                                </button>
                            )}
                            {onRemoveScopeTag && (
                                <button
                                    type="button"
                                    onClick={() => onRemoveScopeTag(tag.id)}
                                    className="h-3.5 w-3.5 rounded-xs flex items-center justify-center text-gray-400 hover:text-gray-600 hover:bg-gray-200 transition-colors"
                                >
                                    <X className="h-2.5 w-2.5" />
                                </button>
                            )}
                        </span>
                    ))}
                    {onAddScope && (
                        <button
                            type="button"
                            onClick={onAddScope}
                            className="text-[11px] font-medium text-gray-400 hover:text-gray-600 transition-colors"
                        >
                            + add
                        </button>
                    )}
                </div>
            )}

            {/* Attached document pills */}
            {attachedDocuments.length > 0 && onRemoveDocument && (
                <div className="flex flex-wrap gap-1.5">
                    {attachedDocuments.map((doc) => (
                        <div
                            key={doc.id}
                            className="flex items-center gap-1.5 px-2 py-1 rounded-sm bg-muted/60 border border-border/50 text-xs group"
                        >
                            <FileText className="h-3 w-3 text-muted-foreground shrink-0" />
                            <span className="truncate max-w-32">
                                {doc.originalName}
                            </span>
                            <button
                                onClick={() => onRemoveDocument(doc.id)}
                                className="ml-0.5 h-3.5 w-3.5 flex items-center justify-center rounded-sm opacity-50 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive transition-all"
                            >
                                <X className="h-2.5 w-2.5" />
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {/* Input field */}
            <div className="bg-white border border-gray-200 rounded-md px-2 py-1 focus-within:border-gray-300 transition-all">
                <div className="flex items-end gap-2">
                    {/* Document attachment button */}
                    {onAttachDocument && onRemoveDocument ? (
                        <DocumentAttachment
                            attachedDocuments={attachedDocuments}
                            onAttach={onAttachDocument}
                            onRemove={onRemoveDocument}
                            showAttachedList={false}
                            disabled={disabled}
                            trigger={
                                <button
                                    type="button"
                                    className="shrink-0 h-6 w-6 rounded-sm flex items-center justify-center text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors mb-0.5 cursor-pointer"
                                >
                                    <Plus className="h-4 w-4" />
                                </button>
                            }
                        />
                    ) : (
                        <button
                            type="button"
                            disabled
                            className="shrink-0 h-6 w-6 rounded-sm flex items-center justify-center text-gray-400 mb-0.5 opacity-30"
                        >
                            <Plus className="h-4 w-4" />
                        </button>
                    )}
                    <textarea
                        ref={textareaRef}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={onKeyDown}
                        placeholder={placeholder}
                        disabled={disabled}
                        rows={1}
                        className="flex-1 min-h-7 max-h-28 resize-none bg-transparent border-0 font-sans text-xs leading-snug text-gray-700 placeholder:text-xs placeholder:text-gray-400 focus:outline-none focus:ring-0 overflow-y-auto py-1.5"
                    />
                    {isRunning ? (
                        <Button
                            onClick={onStop}
                            size="icon"
                            aria-label="Stop"
                            className="shrink-0 h-6 w-6 rounded-full bg-gray-800 text-white hover:bg-gray-700 mb-0.5 cursor-pointer"
                        >
                            <Square className="h-3 w-3 fill-current" />
                        </Button>
                    ) : (
                        <Button
                            onClick={onSend}
                            size="icon"
                            disabled={!input.trim() || disabled}
                            className="shrink-0 h-6 w-6 rounded-full bg-gray-800 text-white hover:bg-gray-700 disabled:opacity-30 mb-0.5 cursor-pointer"
                        >
                            {disabled ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <ArrowUp className="h-3.5 w-3.5" />
                            )}
                        </Button>
                    )}
                </div>
            </div>

            {/* Action hints */}
            <div className="flex items-center justify-center gap-3 text-[10px] text-gray-400">
                <span className="inline-flex items-center gap-1">
                    <CornerDownLeft className="h-2.5 w-2.5" />
                    send
                </span>
                <span className="inline-flex items-center gap-1">
                    <span className="text-[9px]">⇧↵</span>
                    new line
                </span>
            </div>
        </div>
    );
}
