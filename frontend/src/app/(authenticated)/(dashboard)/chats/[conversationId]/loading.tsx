import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
    return (
        <div className="flex flex-col h-full bg-background">
            {/* Chat header */}
            <div className="px-4 py-3 border-b border-gray-200 shrink-0">
                <Skeleton className="h-5 w-48 mb-1.5" />
                <Skeleton className="h-3.5 w-32" />
            </div>
            {/* Messages */}
            <div className="flex-1 overflow-auto px-4 py-5 space-y-6">
                {/* User message */}
                <div className="flex justify-end">
                    <Skeleton className="h-10 w-64 rounded-lg" />
                </div>
                {/* Assistant message */}
                <div className="space-y-2">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-5/6" />
                    <Skeleton className="h-4 w-3/4" />
                </div>
                {/* User message */}
                <div className="flex justify-end">
                    <Skeleton className="h-10 w-48 rounded-lg" />
                </div>
                {/* Assistant message */}
                <div className="space-y-2">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-4/5" />
                </div>
            </div>
            {/* Input bar */}
            <div className="px-3 py-2.5 shrink-0 border-t border-gray-100">
                <Skeleton className="h-10 w-full rounded-lg" />
            </div>
        </div>
    );
}
