'use client';

import { useState, useRef, useLayoutEffect } from 'react';
import { Pencil } from 'lucide-react';
import { cn } from '@/lib/utils';

export function placeCaretAtEnd(el: HTMLElement) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
}

export interface EditableContentProps {
    value: string;
    onSave: (value: string) => void;
    placeholder?: string;
    className?: string;
    inputClassName?: string;
    textStyle?: string;
    autoFocus?: boolean;
    readOnly?: boolean;
}

/** Notion-style inline editable: single contentEditable div, no visible box. */
export const EditableContent = ({
    value,
    onSave,
    placeholder = 'Click to edit',
    className = '',
    inputClassName = '',
    textStyle = '',
    autoFocus = false,
    readOnly: contentReadOnly = false,
}: EditableContentProps) => {
    const [isEditing, setIsEditing] = useState(autoFocus);
    const [displayValue, setDisplayValue] = useState(value);
    const [prevValue, setPrevValue] = useState(value);
    // Derived state pattern to sync value from props when not editing
    if (value !== prevValue && !isEditing) {
        setPrevValue(value);
        setDisplayValue(value);
    }

    const [editEmpty, setEditEmpty] = useState(autoFocus && !value.trim());
    const ref = useRef<HTMLDivElement>(null);
    const discardOnBlurRef = useRef(false);

    useLayoutEffect(() => {
        if (!isEditing || !ref.current) return;
        const el = ref.current;
        if (autoFocus) {
            el.focus();
        }
        // Clear first to avoid appending to any residual content (e.g. <br> from browser)
        el.textContent = '';
        el.textContent = displayValue;
        placeCaretAtEnd(el);
    }, [isEditing, displayValue, autoFocus]);

    const handleBlur = () => {
        if (discardOnBlurRef.current) {
            discardOnBlurRef.current = false;
            setDisplayValue(value);
            setIsEditing(false);
            return;
        }
        const el = ref.current;
        const raw = el?.textContent ?? '';
        const trimmed = raw.trim();
        if (trimmed !== value) onSave(trimmed);
        setDisplayValue(trimmed || value);
        setIsEditing(false);
    };

    const handleInput = () => {
        const raw = ref.current?.textContent ?? '';
        setEditEmpty(!raw.trim());
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLDivElement).blur();
        }
        if (e.key === 'Escape') {
            discardOnBlurRef.current = true;
            if (ref.current) ref.current.textContent = displayValue;
            (e.target as HTMLDivElement).blur();
        }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        document.execCommand('insertText', false, text);
        // Update empty state after paste (execCommand is sync but DOM updates after)
        queueMicrotask(handleInput);
    };

    const handleClick = (e: React.MouseEvent | React.KeyboardEvent) => {
        // Prevent row selection or opening side panel
        e.stopPropagation();
        if (contentReadOnly) return;
        if (!isEditing) {
            setIsEditing(true);
            setEditEmpty(!displayValue.trim());
        }
    };

    if (isEditing) {
        return (
            <div className={cn('relative', className)}>
                <div
                    ref={ref}
                    contentEditable
                    suppressContentEditableWarning
                    onBlur={handleBlur}
                    onInput={handleInput}
                    onKeyDown={handleKeyDown}
                    onPaste={handlePaste}
                    className={cn(
                        'outline-none cursor-text',
                        'rounded px-1 py-0.5 -mx-1 -my-0.5',
                        'bg-muted/40 focus:bg-muted/60',
                        'transition-colors duration-150',
                        'min-h-[1.5em] w-full',
                        textStyle,
                        inputClassName,
                    )}
                />
                {/* Placeholder overlay when empty */}
                {editEmpty && (
                    <div
                        className={cn(
                            'pointer-events-none absolute left-0 top-0 px-1 py-0.5 text-muted-foreground/50 italic',
                            'min-h-[1.5em]',
                            textStyle,
                        )}
                        aria-hidden
                    >
                        {placeholder}
                    </div>
                )}
            </div>
        );
    }

    return (
        <div
            role={contentReadOnly ? undefined : 'button'}
            tabIndex={contentReadOnly ? undefined : 0}
            onClick={handleClick}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleClick(e);
                }
            }}
            className={cn(
                'group rounded -ml-1 pl-1 pr-1 border border-transparent',
                !contentReadOnly &&
                    'cursor-pointer hover:bg-muted/30 active:bg-muted/40',
                'transition-colors duration-150',
                'flex items-center gap-2',
                className,
            )}
            title={contentReadOnly ? undefined : 'Click to edit'}
        >
            <div className={cn('flex-1 min-h-[1.5em]', textStyle)}>
                {displayValue || (
                    <span className="text-muted-foreground/50 italic">
                        {contentReadOnly ? '—' : placeholder}
                    </span>
                )}
            </div>
            {!contentReadOnly && (
                <Pencil className="h-3.5 w-3.5 text-muted-foreground/40 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
            )}
        </div>
    );
};
