import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="h-full overflow-auto bg-background">
            {/* Tab bar */}
            <div className="sticky top-0 z-10 bg-background border-b border-gray-200">
                <div className="flex items-center justify-between px-6 h-[52px]">
                    <div className="flex items-center gap-1">
                        {[1, 2, 3, 4].map((i) => (
                            <Skeleton key={i} className="h-8 w-24 rounded-md" />
                        ))}
                    </div>
                    <div className="flex items-center gap-2">
                        <Skeleton className="h-8 w-8 rounded-md" />
                        <Skeleton className="h-8 w-8 rounded-md" />
                    </div>
                </div>
            </div>
            {/* Content */}
            <div className="w-full px-6 py-6">
                <div className="max-w-[900px] mx-auto space-y-4">
                    <Skeleton className="h-48 w-full rounded-lg" />
                    <Skeleton className="h-32 w-full rounded-lg" />
                </div>
            </div>
        </div>
    );
}
