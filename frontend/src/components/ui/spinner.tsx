import { cn } from '@/lib/utils';

interface SpinnerProps {
    size?: 'sm' | 'md' | 'lg';
    className?: string;
}

const sizeMap = {
    sm: 'h-3 w-3 border-2',
    md: 'h-5 w-5 border-2',
    lg: 'h-7 w-7 border-[3px]',
};

export function Spinner({ size = 'md', className }: SpinnerProps) {
    return (
        <div
            role="status"
            aria-label="Loading"
            className={cn(
                'animate-spin rounded-full border-current border-t-transparent',
                sizeMap[size],
                className,
            )}
        />
    );
}
