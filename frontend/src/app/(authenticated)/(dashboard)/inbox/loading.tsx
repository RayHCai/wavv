import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="flex flex-col h-full">
            {/* Header */}
            <div className="border-b border-gray-200 px-3 sm:px-4 py-3 shrink-0">
                <div className="flex items-center gap-3">
                    <Skeleton className="h-5 w-5 rounded" />
                    <div>
                        <Skeleton className="h-5 w-20 mb-1" />
                        <Skeleton className="h-3 w-56" />
                    </div>
                </div>
            </div>
            {/* Content */}
            <div className="flex-1 overflow-auto px-3 sm:px-4 py-3 space-y-1.5">
                {[1, 2, 3, 4].map((i) => (
                    <div
                        key={i}
                        className="flex items-start gap-2 p-3 rounded-md border border-gray-200"
                    >
                        <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                        <div className="flex-1 space-y-1.5">
                            <Skeleton className="h-4 w-64" />
                            <Skeleton className="h-3 w-40" />
                        </div>
                        <div className="flex gap-2 shrink-0">
                            <Skeleton className="h-8 w-20 rounded" />
                            <Skeleton className="h-8 w-32 rounded" />
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
