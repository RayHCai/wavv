import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="flex flex-col h-full">
            {/* Header */}
            <div className="border-b border-gray-200 px-3 sm:px-4 py-3 shrink-0">
                <div className="flex items-center gap-2 mb-3">
                    <Skeleton className="h-5 w-5 rounded" />
                    <div>
                        <Skeleton className="h-5 w-32 mb-1" />
                        <Skeleton className="h-3.5 w-48" />
                    </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                    <Skeleton className="h-7 w-full sm:w-52 rounded-md" />
                    <Skeleton className="h-7 w-40 rounded-md" />
                </div>
            </div>
            {/* Content */}
            <div className="flex-1 overflow-auto px-3 sm:px-4 py-3 space-y-1.5">
                {[1, 2, 3, 4].map((i) => (
                    <div
                        key={i}
                        className="flex items-center gap-2 p-2 rounded-sm border border-gray-200"
                    >
                        <Skeleton className="h-8 w-8 rounded" />
                        <div className="flex-1 space-y-1.5">
                            <Skeleton className="h-3.5 w-48" />
                            <Skeleton className="h-3 w-32" />
                        </div>
                        <Skeleton className="h-5 w-16 rounded-full" />
                    </div>
                ))}
            </div>
        </div>
    );
}
