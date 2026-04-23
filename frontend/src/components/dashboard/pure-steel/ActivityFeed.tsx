'use client';

import React from 'react';
import {
    Upload,
    MessageSquare,
    CheckCircle,
    UserPlus,
    FileText,
    LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';

export interface ActivityItem {
    id: string;
    type: 'upload' | 'comment' | 'status_change' | 'assignment' | 'review';
    title: string;
    description: string;
    user: {
        name: string;
        avatar?: string;
    };
    timestamp: Date;
}

export interface ActivityStat {
    label: string;
    value: string | number;
    subLabel?: string;
    icon?: LucideIcon;
    progress?: number;
}

interface ActivityFeedProps {
    activities: ActivityItem[];
    stats: ActivityStat[];
    className?: string;
    isLoading?: boolean;
    /** When true the card fills its container height and the activity list scrolls freely */
    expandHeight?: boolean;
}

const ACTIVITY_ICONS: Record<ActivityItem['type'], LucideIcon> = {
    upload: Upload,
    comment: MessageSquare,
    status_change: CheckCircle,
    assignment: UserPlus,
    review: FileText,
};

const ACTIVITY_TYPE_LABELS: Record<ActivityItem['type'], string> = {
    upload: 'Uploaded',
    comment: 'Commented',
    status_change: 'Updated',
    assignment: 'Assigned',
    review: 'Reviewed',
};

function formatTimestamp(date: Date): string {
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;

    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getInitials(name: string): string {
    return name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);
}

export function ActivityFeed({
    activities,
    stats,
    className,
    isLoading = false,
    expandHeight = false,
}: ActivityFeedProps) {
    return (
        <Card
            className={cn(
                'bg-card rounded-lg border border-gray-200',
                'overflow-hidden gap-0 py-0',
                expandHeight && 'h-full flex flex-col',
                className,
            )}
        >
            <CardHeader className="px-4.5 pt-4.5 pb-4 border-b-0 gap-0 shrink-0">
                <CardTitle className="text-[14px] font-semibold tracking-tight text-gray-800 leading-none">
                    Recent Activity
                </CardTitle>
            </CardHeader>

            {/* Activity List */}
            <CardContent
                className={cn(
                    'px-0 pb-0',
                    expandHeight && 'flex-1 min-h-0 flex flex-col',
                )}
            >
                <div
                    className={cn(
                        'px-4.5 overflow-y-auto',
                        expandHeight ? 'flex-1 min-h-0' : 'max-h-80',
                    )}
                >
                    {isLoading ? (
                        <div className="space-y-0">
                            {Array.from({ length: 5 }).map((_, i) => (
                                <div key={i}>
                                    <div className="flex gap-2.5 py-2">
                                        <Skeleton className="shrink-0 w-8 h-8 rounded-lg bg-gray-200" />
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center justify-between gap-2 mb-1">
                                                <Skeleton className="h-2 w-12 bg-gray-200" />
                                                <Skeleton className="h-2 w-8 bg-gray-200" />
                                            </div>
                                            <Skeleton className="h-3 w-full bg-gray-200" />
                                        </div>
                                    </div>
                                    {i < 4 && (
                                        <Separator className="bg-gray-100" />
                                    )}
                                </div>
                            ))}
                        </div>
                    ) : activities.length === 0 ? (
                        <div className="py-8 text-center">
                            <p className="font-sans text-[12px] text-gray-500">
                                No recent activity
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-0">
                            {activities.map((activity, index) => {
                                const Icon = ACTIVITY_ICONS[activity.type];
                                const isLast = index === activities.length - 1;

                                return (
                                    <div key={activity.id}>
                                        <div className="flex gap-2.5 py-2">
                                            {/* Avatar with icon overlay */}
                                            <div className="relative shrink-0">
                                                <Avatar className="w-8 h-8 rounded-lg bg-accent-50">
                                                    <AvatarFallback className="rounded-lg bg-accent-50 text-(--accent) text-[10px] font-semibold">
                                                        {getInitials(
                                                            activity.user.name,
                                                        )}
                                                    </AvatarFallback>
                                                </Avatar>
                                                <div className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-sm bg-accent-50 flex items-center justify-center">
                                                    <Icon
                                                        className="w-2 h-2 text-(--accent)"
                                                        strokeWidth={2}
                                                    />
                                                </div>
                                            </div>

                                            {/* Content */}
                                            <div className="flex-1 min-w-0">
                                                {/* Badge + Timestamp */}
                                                <div className="flex items-center justify-between gap-2 mb-0.5">
                                                    <Badge
                                                        variant="outline"
                                                        className="font-sans text-[9px] font-semibold uppercase tracking-wide text-(--accent) bg-transparent border-transparent px-0 py-0 h-auto rounded-none"
                                                    >
                                                        {
                                                            ACTIVITY_TYPE_LABELS[
                                                                activity.type
                                                            ]
                                                        }
                                                    </Badge>
                                                    <span className="text-xs text-gray-400">
                                                        {formatTimestamp(
                                                            activity.timestamp,
                                                        )}
                                                    </span>
                                                </div>

                                                {/* Description */}
                                                <p className="text-sm leading-[1.4] text-gray-700">
                                                    {activity.description}
                                                </p>
                                            </div>
                                        </div>
                                        {!isLast && (
                                            <Separator className="bg-gray-100" />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* Footer Stats */}
                {(isLoading || stats.length > 0) && (
                    <div className="shrink-0 px-4.5 pt-3 pb-4.5 border-t border-gray-200 mt-4">
                        <div className="grid grid-cols-2 gap-2">
                            {isLoading
                                ? Array.from({ length: 2 }).map((_, i) => (
                                      <div
                                          key={i}
                                          className="px-3 py-2.5 rounded-lg border border-gray-200"
                                      >
                                          <Skeleton className="h-2 w-16 bg-gray-200 mb-2" />
                                          <Skeleton className="h-6 w-8 bg-gray-200 mb-1" />
                                          <Skeleton className="h-2 w-10 bg-gray-200" />
                                      </div>
                                  ))
                                : stats.map((stat, index) => (
                                      <div
                                          key={index}
                                          className="px-3 py-2.5 rounded-lg border border-gray-200"
                                      >
                                          {/* Label */}
                                          <div className="font-sans text-[8px] font-medium text-gray-500 mb-1">
                                              {stat.label}
                                          </div>

                                          {/* Value */}
                                          <div className="text-lg font-semibold tracking-tight text-gray-800">
                                              {stat.value}
                                          </div>

                                          {/* Sub-label */}
                                          {stat.subLabel && (
                                              <div className="font-sans text-[9px] text-gray-500 mt-0.5">
                                                  {stat.subLabel}
                                              </div>
                                          )}

                                          {/* Optional progress bar */}
                                          {stat.progress !== undefined && (
                                              <Progress
                                                  value={stat.progress}
                                                  className="mt-1.5 h-1 bg-gray-200"
                                              />
                                          )}
                                      </div>
                                  ))}
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
