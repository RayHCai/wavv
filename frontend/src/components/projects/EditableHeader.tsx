'use client';

import { useState, useRef, useLayoutEffect } from 'react';
import { cn } from '@/lib/utils';
import { placeCaretAtEnd } from './EditableContent';

export interface EditableHeaderProps {
    initialValue: string;
    icon?: React.ComponentType<{ className?: string }>;
    className?: string;
    onSave: (value: string) => void;
    placeholder?: string;
    readOnly?: boolean;
}

/** Notion-style inline editable header using contentEditable for seamless editing */
export const EditableHeader = ({
    initialValue,
    icon: Icon,
    onSave,
    placeholder = 'Field name...',
    readOnly: editableReadOnly = false,
}: EditableHeaderProps) => {
    const [isEditing, setIsEditing] = useState(false);
    const [displayValue, setDisplayValue] = useState(initialValue);
    const [prevValue, setPrevValue] = useState(initialValue);
    // Derived state pattern to sync value from props when not editing
    if (initialValue !== prevValue && !isEditing) {
        setPrevValue(initialValue);
        setDisplayValue(initialValue);
    }

    const [editEmpty, setEditEmpty] = useState(false);
    const headerRef = useRef<HTMLDivElement>(null);
    const discardOnBlurRef = useRef(false);

    useLayoutEffect(() => {
        if (!isEditing || !headerRef.current) return;
        const el = headerRef.current;
        el.focus();
        el.textContent = '';
        el.textContent = displayValue;
        placeCaretAtEnd(el);
    }, [isEditing, displayValue]);

    const handleBlur = () => {
        if (discardOnBlurRef.current) {
            discardOnBlurRef.current = false;
            setDisplayValue(initialValue);
            setIsEditing(false);
            return;
        }
        const el = headerRef.current;
        const raw = el?.textContent ?? '';
        const trimmed = raw.trim();
        if (trimmed && trimmed !== initialValue) {
            onSave(trimmed);
        }
        setDisplayValue(trimmed || initialValue);
        setIsEditing(false);
    };

    const handleInput = () => {
        const raw = headerRef.current?.textContent ?? '';
        setEditEmpty(!raw.trim());
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLDivElement).blur();
        }
        if (e.key === 'Escape') {
            discardOnBlurRef.current = true;
            if (headerRef.current) headerRef.current.textContent = displayValue;
            (e.target as HTMLDivElement).blur();
        }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        document.execCommand('insertText', false, text);
        queueMicrotask(handleInput);
    };

    const handleClick = (e: React.MouseEvent | React.KeyboardEvent) => {
        e.stopPropagation();
        if (editableReadOnly) return;
        if (!isEditing) {
            setIsEditing(true);
            setEditEmpty(!displayValue.trim());
        }
    };

    if (isEditing) {
        return (
            <div
                className={cn(
                    'relative flex items-center gap-2 min-w-0 flex-1',
                )}
            >
                {Icon && (
                    <Icon className="h-3 w-3 shrink-0 text-muted-foreground" />
                )}
                <div className="relative flex-1 min-w-0">
                    <div
                        ref={headerRef}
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
                            'text-[11px] font-semibold tracking-wide uppercase truncate text-[#a1a1aa]',
                            'min-h-[1.5em]',
                        )}
                        onClick={(e) => e.stopPropagation()}
                    />
                    {editEmpty && (
                        <div
                            className={cn(
                                'pointer-events-none absolute left-0 top-0 px-1 py-0.5',
                                'text-sm font-medium text-muted-foreground/50 italic',
                            )}
                            aria-hidden
                        >
                            {placeholder}
                        </div>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div
            role="button"
            tabIndex={0}
            onClick={handleClick}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleClick(e);
                }
            }}
            className={cn(
                'flex items-center gap-2 min-w-0 flex-1',
                'group/header cursor-pointer',
                'rounded px-1 py-0.5 -mx-1 -my-0.5',
                'hover:bg-muted/50 active:bg-muted/70',
                'transition-colors duration-150',
                'relative',
            )}
            title="Click to edit"
        >
            {Icon && (
                <Icon className="h-3 w-3 shrink-0 text-muted-foreground" />
            )}
            <span
                className={cn(
                    'text-[11px] font-semibold tracking-wide uppercase truncate text-[#a1a1aa]',
                    !displayValue && 'text-muted-foreground/50 italic',
                )}
            >
                {displayValue || placeholder}
            </span>
        </div>
    );
};
