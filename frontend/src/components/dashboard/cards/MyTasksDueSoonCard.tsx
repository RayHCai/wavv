'use client';

import React, { useMemo } from 'react';
import { CheckCircle2, Circle, Clock, ListChecks } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DashboardTask } from '@/lib/api';

interface MyTasksDueSoonCardProps {
    tasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    className?: string;
}

const STATUS_CONFIG: Record<
    string,
    { icon: React.ReactNode; color: string; label: string }
> = {
    APPROVED: {
        icon: <CheckCircle2 className="w-3.5 h-3.5" />,
        color: 'text-emerald-500',
        label: 'Complete',
    },
    IN_REVIEW: {
        icon: <Clock className="w-3.5 h-3.5" />,
        color: 'text-blue-500',
        label: 'In Review',
    },
    CHANGES_REQUESTED: {
        icon: <Clock className="w-3.5 h-3.5" />,
        color: 'text-amber-500',
        label: 'Changes Requested',
    },
};

const DEFAULT_STATUS_CONFIG = {
    icon: <Circle className="w-3.5 h-3.5" />,
    color: 'text-[var(--dashboard-text-muted)]',
    label: 'In Preparation',
};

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

        // If fewer than 10 tasks in next 7 days, show all tasks with due dates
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

    function formatDueDate(dateStr: string): string {
        const date = new Date(dateStr);
        const now = new Date();
        const diffMs = date.getTime() - now.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (diffDays === 0) return 'Today';
        if (diffDays === 1) return 'Tomorrow';
        if (diffDays < 0) return `${Math.abs(diffDays)}d overdue`;
        if (diffDays <= 7) return `${diffDays}d left`;

        return date.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
        });
    }

    function getDueDateColor(dateStr: string): string {
        const date = new Date(dateStr);
        const now = new Date();
        const diffMs = date.getTime() - now.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (diffDays < 0) return 'text-red-500';
        if (diffDays <= 1) return 'text-amber-500';
        return 'text-[var(--dashboard-text-muted)]';
    }

    return (
        <div
            className={cn(
                'bg-[var(--dashboard-surface)] rounded-xl border border-[var(--dashboard-border)]',
                'overflow-hidden flex flex-col',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(90,127,154,0.05)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--dashboard-border)]">
                <h2 className="text-[14px] font-semibold tracking-tight text-[var(--dashboard-text-primary)]">
                    My Tasks Due Soon
                </h2>
                <span className="text-[11px] text-[var(--dashboard-text-muted)]">
                    {filteredTasks.length}{' '}
                    {filteredTasks.length === 1 ? 'task' : 'tasks'}
                </span>
            </div>

            {/* Task list */}
            <div className="flex-1 overflow-y-auto px-2 py-1">
                {filteredTasks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-center">
                        <ListChecks className="w-8 h-8 text-[var(--dashboard-text-muted)] mb-2 opacity-40" />
                        <p className="text-[12px] font-medium text-[var(--dashboard-text-muted)]">
                            All caught up!
                        </p>
                        <p className="text-[11px] text-[var(--dashboard-text-muted)] mt-0.5 opacity-70">
                            No tasks due soon
                        </p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-0.5">
                        {filteredTasks.map((task) => {
                            const statusConfig =
                                STATUS_CONFIG[task.approvalStatus] ??
                                DEFAULT_STATUS_CONFIG;

                            return (
                                <button
                                    key={task.id}
                                    onClick={() => onTaskClick?.(task)}
                                    className={cn(
                                        'flex items-center gap-3 w-full text-left px-3 py-2 rounded-lg',
                                        'transition-colors duration-150 cursor-pointer',
                                        'hover:bg-[var(--accent-hover)]',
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
                                        <p className="text-[12px] font-medium text-[var(--dashboard-text-primary)] truncate">
                                            {task.name}
                                        </p>
                                    </div>
                                    {task.dueAt && (
                                        <span
                                            className={cn(
                                                'text-[10px] shrink-0 font-medium whitespace-nowrap',
                                                getDueDateColor(task.dueAt),
                                            )}
                                        >
                                            {formatDueDate(task.dueAt)}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
