import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="h-full w-full bg-background flex flex-col">
            {/* Header */}
            <div className="shrink-0 flex items-center px-5 py-3 border-b border-gray-200">
                <div className="flex flex-col gap-1">
                    <Skeleton className="h-6 w-40" />
                    <Skeleton className="h-3.5 w-56" />
                </div>
            </div>
            {/* Content */}
            <div className="flex-1 min-h-0 px-6 py-4 space-y-4">
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-40 w-full rounded-lg" />
                <Skeleton className="h-32 w-full rounded-lg" />
            </div>
        </div>
    );
}
