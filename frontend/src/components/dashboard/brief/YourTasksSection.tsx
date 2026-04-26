'use client';

import React, { useMemo } from 'react';
import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';
import { Checkbox } from '@/components/ui/checkbox';
import { EASING } from '@/lib/animation';
import type { DashboardTask } from '@/lib/api';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { ClipboardList } from 'lucide-react';

type Priority = 'high' | 'med' | 'low';

const PRIORITY_CONFIG: Record<Priority, { label: string; className: string }> =
    {
        high: {
            label: 'High',
            className: 'bg-[#FCEAEA] text-[#B22424]',
        },
        med: {
            label: 'Med',
            className: 'bg-[#FEF3C7] text-[#92400E]',
        },
        low: {
            label: 'Low',
            className: 'bg-gray-100 text-gray-600',
        },
    };

function getPriority(task: DashboardTask): Priority {
    // Derive priority from approval status or due date urgency
    if (task.approvalStatus === 'IN_REVIEW') return 'high';
    if (task.dueAt) {
        const dueDate = new Date(task.dueAt);
        const now = new Date();
        const hoursUntilDue =
            (dueDate.getTime() - now.getTime()) / (1000 * 60 * 60);
        if (hoursUntilDue < 4) return 'high';
        if (hoursUntilDue < 24) return 'med';
    }
    return 'low';
}

function formatTaskDueLabel(dueAt?: string): string {
    if (!dueAt) return '';
    const due = new Date(dueAt);
    const now = new Date();
    const isToday = due.toDateString() === now.toDateString();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow = due.toDateString() === tomorrow.toDateString();

    if (isToday) {
        // Check if there's a specific time
        const hours = due.getHours();
        if (hours > 0) {
            return `Due ${due.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })} today`;
        }
        return 'Due today';
    }
    if (isTomorrow) return 'Due tomorrow';
    return `Due ${due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

interface YourTasksSectionProps {
    tasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    isLoading?: boolean;
}

export function YourTasksSection({
    tasks,
    onTaskClick,
    isLoading,
}: YourTasksSectionProps) {
    const sortedTasks = useMemo(() => {
        return [...tasks].sort((a, b) => {
            if (a.dueAt && b.dueAt)
                return (
                    new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime()
                );
            if (a.dueAt) return -1;
            if (b.dueAt) return 1;
            return a.name.localeCompare(b.name);
        });
    }, [tasks]);

    const highPriorityCount = sortedTasks.filter(
        (t) => getPriority(t) === 'high',
    ).length;

    const todayTasks = sortedTasks.filter((t) => {
        if (!t.dueAt) return false;
        return new Date(t.dueAt).toDateString() === new Date().toDateString();
    });

    return (
        <motion.section
            id="your-tasks"
            className="border-b border-gray-200 pb-10"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASING, delay: 0.25 }}
        >
            <div className="flex items-baseline justify-between gap-3 mb-4 flex-wrap">
                <h2 className="text-section text-gray-900">Your tasks</h2>
                <span className="text-[13px] text-gray-500 shrink-0">
                    {todayTasks.length > 0
                        ? `${todayTasks.length} due today`
                        : `${sortedTasks.length} tasks`}
                    {highPriorityCount > 0 &&
                        ` \u00B7 ${highPriorityCount} high priority`}
                </span>
            </div>

            <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
                {isLoading && sortedTasks.length === 0 ? (
                    <div className="px-5 py-3 space-y-1">
                        {Array.from({ length: 4 }).map((_, i) => (
                            <div
                                key={i}
                                className="flex items-center gap-3 py-3"
                            >
                                <Skeleton className="h-4 w-4 rounded shrink-0" />
                                <Skeleton className="h-4 flex-1" />
                                <Skeleton className="h-5 w-12 shrink-0" />
                                <Skeleton className="h-3 w-20 shrink-0" />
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
                    sortedTasks.map((task, index) => {
                        const priority = getPriority(task);
                        const config = PRIORITY_CONFIG[priority];
                        const dueLabel = formatTaskDueLabel(task.dueAt);

                        return (
                            <button
                                key={task.id}
                                onClick={() => onTaskClick?.(task)}
                                className={cn(
                                    'flex items-center gap-3 w-full text-left px-3 sm:px-5 py-3.5',
                                    'transition-colors hover:bg-gray-50',
                                    index < sortedTasks.length - 1 &&
                                        'border-b border-gray-100',
                                )}
                            >
                                <Checkbox
                                    className="shrink-0"
                                    onClick={(e) => e.stopPropagation()}
                                />

                                <div className="flex-1 min-w-0">
                                    <span className="text-[14px] text-gray-900 block">
                                        {task.name}
                                    </span>
                                    <div className="flex items-center gap-2 mt-1">
                                        <span
                                            className={cn(
                                                'inline-flex items-center rounded-sm px-1.5 py-0.5 text-[11px] font-medium',
                                                config.className,
                                            )}
                                        >
                                            {config.label}
                                        </span>
                                        {dueLabel && (
                                            <span className="text-[12px] text-gray-400">
                                                {dueLabel}
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </button>
                        );
                    })
                )}
            </div>
        </motion.section>
    );
}
