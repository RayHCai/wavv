'use client';

import React, { useMemo } from 'react';
import { ClipboardList, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { getApprovalStatusConfig } from '@/lib/statusConfig';
import { formatDueDate, getDueDateColor } from '@/lib/dateUtils';
import type { DashboardTask } from '@/lib/api';

interface MyTasksDueSoonCardProps {
    tasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    isLoading?: boolean;
    className?: string;
}

export function MyTasksDueSoonCard({
    tasks,
    onTaskClick,
    isLoading,
    className,
}: MyTasksDueSoonCardProps) {
    const sortedTasks = useMemo(() => {
        return [...tasks].sort((a, b) => {
            // Tasks with due dates first, sorted ascending
            if (a.dueAt && b.dueAt)
                return (
                    new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime()
                );
            if (a.dueAt) return -1;
            if (b.dueAt) return 1;
            // Tasks without due dates sorted by name
            return a.name.localeCompare(b.name);
        });
    }, [tasks]);

    return (
        <div
            className={cn(
                'bg-card rounded-md border border-gray-200',
                'overflow-hidden flex flex-col shadow-sm',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-gray-200">
                <h2 className="font-semibold tracking-[-0.02em] text-[11px] text-gray-900">
                    My Tasks
                </h2>
                {isLoading && sortedTasks.length === 0 ? (
                    <Skeleton className="h-3.5 w-12" />
                ) : (
                    <span className="text-xs font-medium text-gray-400">
                        {sortedTasks.length}{' '}
                        {sortedTasks.length === 1 ? 'task' : 'tasks'}
                    </span>
                )}
            </div>

            {/* Task list */}
            <div className="flex-1 overflow-y-auto">
                {isLoading && sortedTasks.length === 0 ? (
                    <div className="px-4 py-2 space-y-1">
                        {Array.from({ length: 4 }).map((_, i) => (
                            <div
                                key={i}
                                className="flex items-center gap-2.5 py-2"
                            >
                                <Skeleton className="h-4 w-4 rounded shrink-0" />
                                <Skeleton className="h-4 flex-1" />
                                <Skeleton className="h-3 w-16 shrink-0" />
                            </div>
                        ))}
                    </div>
                ) : sortedTasks.length === 0 ? (
                    <Empty
                        icon={<ClipboardList className="w-5 h-5" />}
                        title="All caught up!"
                        description="No tasks assigned"
                        className="py-10"
                    />
                ) : (
                    <div>
                        {sortedTasks.map((task, index) => {
                            const statusConfig = getApprovalStatusConfig(
                                task.approvalStatus,
                            );

                            return (
                                <React.Fragment key={task.id}>
                                    <button
                                        onClick={() => onTaskClick?.(task)}
                                        className={cn(
                                            'flex items-center gap-2.5 w-full text-left px-4 py-2',
                                            'transition-colors duration-150 cursor-pointer',
                                            'hover:bg-gray-50',
                                        )}
                                    >
                                        <span
                                            className={cn(
                                                'shrink-0',
                                                statusConfig.color,
                                            )}
                                        >
                                            {statusConfig.icon}
                                        </span>
                                        <div className="flex-1 min-w-0">
                                            <p className="font-sans text-[13px] font-medium text-gray-900 truncate">
                                                {task.name}
                                            </p>
                                        </div>
                                        {task.dueAt && (
                                            <span
                                                className={cn(
                                                    'font-sans text-[11px] font-medium shrink-0 whitespace-nowrap tabular-nums',
                                                    getDueDateColor(task.dueAt),
                                                )}
                                            >
                                                {formatDueDate(task.dueAt)}
                                            </span>
                                        )}
                                        <ExternalLink className="shrink-0 w-3 h-3 text-gray-400 ml-auto" />
                                    </button>
                                    {index < sortedTasks.length - 1 && (
                                        <Separator className="bg-[color:var(--gray-100)]" />
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
