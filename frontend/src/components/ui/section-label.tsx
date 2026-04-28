import { cn } from '@/lib/utils';

interface SectionLabelProps {
    children: React.ReactNode;
    className?: string;
    as?: 'span' | 'div' | 'h3' | 'label';
}

export function SectionLabel({
    children,
    className,
    as: Tag = 'div',
}: SectionLabelProps) {
    return (
        <Tag
            className={cn(
                'text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500',
                className,
            )}
        >
            {children}
        </Tag>
    );
}
