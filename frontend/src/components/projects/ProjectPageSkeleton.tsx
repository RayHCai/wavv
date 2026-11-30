import { Skeleton } from '@/components/ui/skeleton';

export function ProjectPageSkeleton() {
    return (
        <div className="flex flex-col h-full bg-background overflow-hidden">
            {/* Header skeleton */}
            <div className="sticky top-0 z-10 border-b border-gray-200 px-4 py-3 flex items-center justify-between shrink-0 bg-background/95">
                <div className="flex flex-col gap-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-7 w-56" />
                </div>
                <div className="flex gap-1.5">
                    <Skeleton className="h-8 w-20 rounded-md" />
                    <Skeleton className="h-8 w-24 rounded-md" />
                </div>
            </div>
            {/* Toolbar skeleton */}
            <div className="px-4 py-2 flex items-center gap-1.5 shrink-0 border-b border-gray-200">
                <Skeleton className="h-8 w-20 rounded-md" />
                <Skeleton className="h-8 w-20 rounded-md" />
                <Skeleton className="h-8 w-20 rounded-md" />
            </div>
            {/* Content skeleton -- task rows */}
            <div className="flex-1 overflow-auto px-4 pb-4 pt-3 space-y-1.5">
                {[...Array(8)].map((_, i) => (
                    <Skeleton key={i} className="h-12 w-full rounded-md" />
                ))}
            </div>
        </div>
    );
}
