'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';
import { EASING } from '@/lib/animation';
import type { DashboardTask } from '@/lib/api';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import {
    ArrowUpRight,
    ChevronLeft,
    ChevronRight,
    ClipboardList,
} from 'lucide-react';

const ROWS_PER_PAGE = 5;
const ROW_HEIGHT = 64; // px
const LIST_HEIGHT = ROWS_PER_PAGE * ROW_HEIGHT; // fixed container height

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
    page?: number;
    totalPages?: number;
    total?: number;
    onPageChange?: (page: number) => void;
}

export function YourTasksSection({
    tasks,
    onTaskClick,
    isLoading,
    page,
    totalPages,
    total,
    onPageChange,
}: YourTasksSectionProps) {
    // Tasks arrive pre-sorted by priority from the server
    const highPriorityCount = tasks.filter(
        (t) => getPriority(t) === 'high',
    ).length;

    const todayTasks = tasks.filter((t) => {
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
                        : `${total ?? tasks.length} tasks`}
                    {highPriorityCount > 0 &&
                        ` \u00B7 ${highPriorityCount} high priority`}
                </span>
            </div>

            <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
                <div style={{ minHeight: LIST_HEIGHT }}>
                    {isLoading && tasks.length === 0 ? (
                        <div className="px-5">
                            {Array.from({ length: ROWS_PER_PAGE }).map(
                                (_, i) => (
                                    <div
                                        key={i}
                                        className="flex items-center gap-3"
                                        style={{ height: ROW_HEIGHT }}
                                    >
                                        <Skeleton className="h-4 flex-1" />
                                        <Skeleton className="h-5 w-12 shrink-0" />
                                        <Skeleton className="h-3 w-20 shrink-0" />
                                    </div>
                                ),
                            )}
                        </div>
                    ) : tasks.length === 0 ? (
                        <div
                            className="flex items-center justify-center"
                            style={{ minHeight: LIST_HEIGHT }}
                        >
                            <Empty
                                icon={<ClipboardList className="w-5 h-5" />}
                                title="All caught up!"
                                description="No tasks assigned"
                            />
                        </div>
                    ) : (
                        tasks.map((task, index) => {
                            const priority = getPriority(task);
                            const config = PRIORITY_CONFIG[priority];
                            const dueLabel = formatTaskDueLabel(task.dueAt);

                            return (
                                <div
                                    key={task.id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => onTaskClick?.(task)}
                                    onKeyDown={(e) => {
                                        if (
                                            e.key === 'Enter' ||
                                            e.key === ' '
                                        ) {
                                            e.preventDefault();
                                            onTaskClick?.(task);
                                        }
                                    }}
                                    className={cn(
                                        'group flex items-center gap-3 w-full text-left px-3 sm:px-5 cursor-pointer',
                                        'transition-colors hover:bg-gray-50',
                                        index < tasks.length - 1 &&
                                            'border-b border-gray-100',
                                    )}
                                    style={{ height: ROW_HEIGHT }}
                                >
                                    <div className="flex-1 min-w-0">
                                        <span className="text-[14px] text-gray-900 block truncate">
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
                                            {task.project?.name && (
                                                <span className="text-[12px] text-gray-400 truncate max-w-[140px]">
                                                    {task.project.name}
                                                </span>
                                            )}
                                            {dueLabel && (
                                                <span className="text-[12px] text-gray-400">
                                                    {dueLabel}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <ArrowUpRight className="w-4 h-4 shrink-0 text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                                </div>
                            );
                        })
                    )}
                </div>

                {totalPages !== undefined && totalPages > 1 && (
                    <div className="flex items-center justify-between px-3 sm:px-5 py-2.5 border-t border-gray-100">
                        <span className="text-[12px] text-gray-400">
                            Page {page} of {totalPages}
                        </span>
                        <div className="flex items-center gap-1">
                            <button
                                onClick={() => onPageChange?.(page! - 1)}
                                disabled={page === 1}
                                className={cn(
                                    'inline-flex items-center justify-center h-7 w-7 rounded-md transition-colors',
                                    page === 1
                                        ? 'text-gray-300 cursor-not-allowed'
                                        : 'text-gray-600 hover:bg-gray-100 cursor-pointer',
                                )}
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                                onClick={() => onPageChange?.(page! + 1)}
                                disabled={page === totalPages}
                                className={cn(
                                    'inline-flex items-center justify-center h-7 w-7 rounded-md transition-colors',
                                    page === totalPages
                                        ? 'text-gray-300 cursor-not-allowed'
                                        : 'text-gray-600 hover:bg-gray-100 cursor-pointer',
                                )}
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </motion.section>
    );
}
