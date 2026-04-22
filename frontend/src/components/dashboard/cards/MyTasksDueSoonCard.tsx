'use client';

import React, { useMemo } from 'react';
import { CheckCircle2, Circle, Clock, ClipboardList } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';
import { Empty } from '@/components/ui/empty';
import type { DashboardTask } from '@/lib/api';

interface MyTasksDueSoonCardProps {
    tasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    className?: string;
}

const STATUS_CONFIG: Record<string, { icon: React.ReactNode; color: string }> =
    {
        APPROVED: {
            icon: <CheckCircle2 className="w-3 h-3" />,
            color: 'text-[var(--status-complete)]',
        },
        IN_REVIEW: {
            icon: <Clock className="w-3 h-3" />,
            color: 'text-[var(--status-review)]',
        },
        CHANGES_REQUESTED: {
            icon: <Clock className="w-3 h-3" />,
            color: 'text-[var(--status-pending)]',
        },
    };

const DEFAULT_STATUS_CONFIG = {
    icon: <Circle className="w-3 h-3" />,
    color: 'text-[color:var(--ink-muted)]',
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

        if (diffDays < 0) return 'text-[var(--status-urgent)]';
        if (diffDays <= 1) return 'text-[var(--status-pending)]';
        return 'text-[color:var(--ink-muted)] opacity-60';
    }

    return (
        <div
            className={cn(
                'bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)]',
                'overflow-hidden flex flex-col shadow-sm',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-[color:var(--border)]">
                <h2 className="font-serif font-semibold tracking-[-0.02em] text-[14px] text-[color:var(--ink)]">
                    My Tasks Due Soon
                </h2>
                <span className="section-label">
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
                            const statusConfig =
                                STATUS_CONFIG[task.approvalStatus] ??
                                DEFAULT_STATUS_CONFIG;

                            return (
                                <React.Fragment key={task.id}>
                                    <button
                                        onClick={() => onTaskClick?.(task)}
                                        className={cn(
                                            'flex items-center gap-2.5 w-full text-left px-4 py-2',
                                            'transition-colors duration-150 cursor-pointer',
                                            'hover:bg-[var(--surface-subtle)]',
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
                                            <p className="font-sans text-[13px] font-medium text-[color:var(--ink)] truncate">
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
                                        <Separator className="bg-[color:var(--border-light)]" />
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
