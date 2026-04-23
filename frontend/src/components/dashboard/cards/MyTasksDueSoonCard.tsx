'use client';

import React, { useMemo } from 'react';
import { ClipboardList } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';
import { Empty } from '@/components/ui/empty';
import { getApprovalStatusConfig } from '@/lib/statusConfig';
import { formatDueDate, getDueDateColor } from '@/lib/dateUtils';
import type { DashboardTask } from '@/lib/api';

interface MyTasksDueSoonCardProps {
    tasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    className?: string;
}

export function MyTasksDueSoonCard({
    tasks,
    onTaskClick,
    className,
}: MyTasksDueSoonCardProps) {
    const filteredTasks = useMemo(() => {
        const now = new Date();
        const sevenDaysOut = new Date();
        sevenDaysOut.setDate(sevenDaysOut.getDate() + 7);

        const upcoming = tasks
            .filter((task) => {
                if (!task.dueAt) return false;
                const dueDate = new Date(task.dueAt);
                return dueDate >= now && dueDate <= sevenDaysOut;
            })
            .sort((a, b) => {
                const dateA = a.dueAt ? new Date(a.dueAt).getTime() : 0;
                const dateB = b.dueAt ? new Date(b.dueAt).getTime() : 0;
                return dateA - dateB;
            });

        if (upcoming.length < 10) {
            return tasks
                .filter((task) => task.dueAt)
                .sort((a, b) => {
                    const dateA = a.dueAt ? new Date(a.dueAt).getTime() : 0;
                    const dateB = b.dueAt ? new Date(b.dueAt).getTime() : 0;
                    return dateA - dateB;
                })
                .slice(0, 10);
        }

        return upcoming;
    }, [tasks]);

    return (
        <div
            className={cn(
                'bg-card rounded-lg border border-gray-200',
                'overflow-hidden flex flex-col shadow-sm',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
                <h2 className="font-semibold tracking-[-0.02em] text-[14px] text-gray-900">
                    My Tasks Due Soon
                </h2>
                <span className="text-xs font-medium text-gray-400">
                    {filteredTasks.length}{' '}
                    {filteredTasks.length === 1 ? 'task' : 'tasks'}
                </span>
            </div>

            {/* Task list */}
            <div className="flex-1 overflow-y-auto">
                {filteredTasks.length === 0 ? (
                    <Empty
                        icon={<ClipboardList className="w-5 h-5" />}
                        title="All caught up!"
                        description="No tasks due soon"
                        className="py-10"
                    />
                ) : (
                    <div>
                        {filteredTasks.map((task, index) => {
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
                                    </button>
                                    {index < filteredTasks.length - 1 && (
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
