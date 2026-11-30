'use client';

import { useDroppable } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '@/lib/utils';

/** Thin sortable wrapper for task rows — exposes drag handle props via render prop */
export function SortableRow({
    id,
    children,
}: {
    id: string;
    children: (
        dragHandleProps: React.HTMLAttributes<HTMLElement>,
    ) => React.ReactNode;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id });

    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
        >
            {isDragging ? (
                <div className="h-8 border border-dashed border-[var(--accent-500)]/20 rounded bg-[var(--accent-500)]/5 mx-0.5 my-px" />
            ) : (
                children({ ...attributes, ...listeners })
            )}
        </div>
    );
}

/** Droppable wrapper for section headers — receives tasks dragged onto the header */
export function DroppableSectionHeader({
    sectionId,
    isOver: _isOver,
    children,
}: {
    sectionId: string | null;
    isOver?: boolean;
    children: (isOver: boolean) => React.ReactNode;
}) {
    const { isOver, setNodeRef } = useDroppable({
        id: sectionId ? `section:${sectionId}` : 'section:none',
    });
    return <div ref={setNodeRef}>{children(isOver)}</div>;
}

/** Thin sortable wrapper for column headers */
export function SortableColumn({
    id,
    className,
    style,
    children,
}: {
    id: string;
    className?: string;
    style?: React.CSSProperties;
    children: (
        dragHandleProps: React.HTMLAttributes<HTMLElement>,
    ) => React.ReactNode;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id });

    return (
        <div
            ref={setNodeRef}
            style={{
                transform: CSS.Transform.toString(transform),
                transition,
                ...style,
            }}
            className={cn(
                className,
                isDragging ? 'opacity-50 z-50' : undefined,
            )}
        >
            {children({ ...attributes, ...listeners })}
        </div>
    );
}

/** Drag-to-resize handle anchored to the right edge of a column header */
export function ColumnResizeHandle({
    fieldId,
    currentWidth,
    onResize,
    onResizeEnd,
}: {
    fieldId: string;
    currentWidth: number;
    onResize: (fieldId: string, newWidth: number) => void;
    onResizeEnd: (fieldId: string, finalWidth: number) => void;
}) {
    const handlePointerDown = (e: React.PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startWidth = currentWidth;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);

        const onPointerMove = (moveEvent: PointerEvent) => {
            const newWidth = Math.max(
                80,
                startWidth + (moveEvent.clientX - startX),
            );
            onResize(fieldId, newWidth);
        };
        const onPointerUp = (upEvent: PointerEvent) => {
            const finalWidth = Math.max(
                80,
                startWidth + (upEvent.clientX - startX),
            );
            onResizeEnd(fieldId, finalWidth);
            document.removeEventListener('pointermove', onPointerMove);
            document.removeEventListener('pointerup', onPointerUp);
        };
        document.addEventListener('pointermove', onPointerMove);
        document.addEventListener('pointerup', onPointerUp);
    };

    return (
        <div
            onPointerDown={handlePointerDown}
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-0 h-full w-1 cursor-col-resize opacity-0 group-hover:opacity-100 hover:opacity-100 hover:bg-[var(--accent-500)]/30 transition-opacity z-10 select-none"
        />
    );
}
