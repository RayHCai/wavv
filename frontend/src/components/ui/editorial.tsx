import * as React from 'react';

import { cn } from '@/lib/utils';

/** Centered column for editorial / brief-style content. Max ~720px. */
function EditorialColumn({ className, ...props }: React.ComponentProps<'div'>) {
    return (
        <div
            data-slot="editorial-column"
            className={cn('mx-auto w-full max-w-[720px] px-6', className)}
            {...props}
        />
    );
}

/** Small uppercase label — sits above a SectionTitle. */
function Eyebrow({ className, ...props }: React.ComponentProps<'span'>) {
    return (
        <span
            data-slot="eyebrow"
            className={cn('eyebrow text-gray-500', className)}
            {...props}
        />
    );
}

/** Serif section heading — the editorial anchor. */
function SectionTitle({
    className,
    as: Comp = 'h2',
    ...props
}: React.ComponentProps<'h2'> & { as?: 'h1' | 'h2' | 'h3' }) {
    return (
        <Comp
            data-slot="section-title"
            className={cn('text-section text-gray-900', className)}
            {...props}
        />
    );
}

/** Eyebrow + SectionTitle + children with faint bottom divider. */
function EditorialSection({
    eyebrow,
    title,
    className,
    children,
    ...props
}: React.ComponentProps<'section'> & {
    eyebrow?: React.ReactNode;
    title?: React.ReactNode;
}) {
    return (
        <section
            data-slot="editorial-section"
            className={cn('space-y-2 border-b border-gray-200 pb-8', className)}
            {...props}
        >
            {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
            {title && <SectionTitle>{title}</SectionTitle>}
            {children}
        </section>
    );
}

/** Lead paragraph — slightly larger, muted, with bolded key facts. */
function LeadParagraph({ className, ...props }: React.ComponentProps<'p'>) {
    return (
        <p
            data-slot="lead-paragraph"
            className={cn(
                'text-body-lg text-gray-600 [&_strong]:text-gray-900 [&_strong]:font-semibold',
                className,
            )}
            {...props}
        />
    );
}

export {
    EditorialColumn,
    Eyebrow,
    SectionTitle,
    EditorialSection,
    LeadParagraph,
};
