'use client';

import {
    NotificationFeed,
    useKnockFeed,
    FilterStatus,
    type NotificationFeedHeaderProps,
} from '@knocklabs/react';
import { Bell, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';

const FILTER_LABELS: Record<string, string> = {
    [FilterStatus.All]: 'All',
    [FilterStatus.Unread]: 'Unread',
    [FilterStatus.Read]: 'Read',
};

function CustomFeedHeader({
    filterStatus,
    setFilterStatus,
    onMarkAllAsReadClick,
}: NotificationFeedHeaderProps) {
    const { feedClient } = useKnockFeed();

    const handleMarkAllAsRead = async (e: React.MouseEvent) => {
        await feedClient.markAllAsRead();
        onMarkAllAsReadClick?.(e, []);
    };

    return (
        <div className="flex items-center justify-between px-3 py-2 border-b border-gray-200">
            <h3 className="text-sm font-semibold text-gray-800">
                Notifications
            </h3>
            <div className="flex items-center gap-2">
                <button
                    onClick={handleMarkAllAsRead}
                    className="text-xs text-gray-800 hover:text-gray-700 underline underline-offset-2 cursor-pointer"
                >
                    Mark all as read
                </button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs text-gray-800 hover:bg-gray-100 gap-1"
                        >
                            {FILTER_LABELS[filterStatus] ?? 'All'}
                            <ChevronDown className="h-3 w-3" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-28">
                        <DropdownMenuRadioGroup
                            value={filterStatus}
                            onValueChange={(val) =>
                                setFilterStatus(val as FilterStatus)
                            }
                        >
                            <DropdownMenuRadioItem value={FilterStatus.All}>
                                All
                            </DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value={FilterStatus.Unread}>
                                Unread
                            </DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value={FilterStatus.Read}>
                                Read
                            </DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </div>
    );
}

export const NotificationBell = () => {
    const { useFeedStore } = useKnockFeed();
    const { metadata } = useFeedStore();

    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-gray-800 hover:bg-gray-100 relative"
                    title="Notifications"
                >
                    <Bell className="h-5 w-5" />
                    {metadata.unread_count > 0 && (
                        <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-red-500 ring-2 ring-background" />
                    )}
                </Button>
            </PopoverTrigger>
            <PopoverContent
                align="end"
                sideOffset={8}
                className="w-80 max-h-128 p-0 overflow-hidden bg-card border-gray-200 shadow-lg"
            >
                <NotificationFeed
                    renderHeader={(props) => <CustomFeedHeader {...props} />}
                />
            </PopoverContent>
        </Popover>
    );
};
