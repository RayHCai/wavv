import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="h-full overflow-auto bg-background">
            {/* Tab bar */}
            <header className="sticky top-0 z-20 flex items-center min-h-[32px] bg-background border-b border-gray-200 px-3 sm:px-4">
                <Skeleton className="h-6 w-6 rounded-md mr-2" />
                <div className="flex flex-col mr-4">
                    <Skeleton className="h-3 w-24 mb-1" />
                    <Skeleton className="h-4 w-36" />
                </div>
                <div className="flex items-center gap-1 ml-auto">
                    {[1, 2, 3].map((i) => (
                        <Skeleton key={i} className="h-7 w-20 rounded-md" />
                    ))}
                </div>
            </header>
            {/* Content */}
            <div className="w-full px-3 sm:px-4 py-4">
                <div className="max-w-[675px] mx-auto space-y-3">
                    <Skeleton className="h-40 w-full rounded-xl" />
                    <Skeleton className="h-32 w-full rounded-xl" />
                </div>
            </div>
        </div>
    );
}
