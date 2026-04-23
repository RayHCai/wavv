'use client';

import React, { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight, CalendarDays } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';
import { getApprovalStatusConfig } from '@/lib/statusConfig';
import {
    isSameDay,
    isInWeek,
    getWeekStart,
    formatDateShort,
    formatWeekRange,
} from '@/lib/dateUtils';
import type { DashboardTask } from '@/lib/api';

type ViewMode = 'day' | 'week';

interface MyAgendaCardProps {
    calendarTasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    className?: string;
}

export function MyAgendaCard({
    calendarTasks,
    onTaskClick,
    className,
}: MyAgendaCardProps) {
    const [viewMode, setViewMode] = useState<ViewMode>('day');
    const [currentDate, setCurrentDate] = useState(() => new Date());

    const navigate = (direction: 'prev' | 'next') => {
        setCurrentDate((prev) => {
            const d = new Date(prev);
            if (viewMode === 'day') {
                d.setDate(d.getDate() + (direction === 'prev' ? -1 : 1));
            } else {
                d.setDate(d.getDate() + (direction === 'prev' ? -7 : 7));
            }
            return d;
        });
    };

    const filteredTasks = useMemo(() => {
        return calendarTasks
            .filter((task) => {
                if (!task.dueAt) return false;
                const taskDate = new Date(task.dueAt);
                if (viewMode === 'day') {
                    return isSameDay(taskDate, currentDate);
                }
                return isInWeek(taskDate, getWeekStart(currentDate));
            })
            .sort((a, b) => {
                const dateA = a.dueAt ? new Date(a.dueAt).getTime() : 0;
                const dateB = b.dueAt ? new Date(b.dueAt).getTime() : 0;
                return dateA - dateB;
            });
    }, [calendarTasks, currentDate, viewMode]);

    const dateLabel =
        viewMode === 'day'
            ? formatDateShort(currentDate)
            : formatWeekRange(getWeekStart(currentDate));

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
                    My Agenda
                </h2>

                {/* Day / Week toggle */}
                <div className="flex items-center bg-gray-50 rounded-md p-0.5 gap-0.5">
                    <button
                        onClick={() => setViewMode('day')}
                        className={cn(
                            'px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer',
                            viewMode === 'day'
                                ? 'bg-card shadow-sm text-gray-900'
                                : 'text-gray-500 hover:text-gray-900',
                        )}
                    >
                        Day
                    </button>
                    <button
                        onClick={() => setViewMode('week')}
                        className={cn(
                            'px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer',
                            viewMode === 'week'
                                ? 'bg-card shadow-sm text-gray-900'
                                : 'text-gray-500 hover:text-gray-900',
                        )}
                    >
                        Week
                    </button>
                </div>
            </div>

            {/* Date navigation */}
            <div className="flex items-center justify-between px-4 py-2 border-b border-gray-200">
                <button
                    onClick={() => navigate('prev')}
                    className={cn(
                        'p-1 rounded-md border border-gray-200',
                        'bg-card text-gray-500',
                        'transition-colors hover:bg-gray-50 cursor-pointer',
                    )}
                >
                    <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-medium text-gray-500 tabular-nums">
                    {dateLabel}
                </span>
                <button
                    onClick={() => navigate('next')}
                    className={cn(
                        'p-1 rounded-md border border-gray-200',
                        'bg-card text-gray-500',
                        'transition-colors hover:bg-gray-50 cursor-pointer',
                    )}
                >
                    <ChevronRight className="w-3.5 h-3.5" />
                </button>
            </div>

            {/* Agenda list */}
            <div className="flex-1 overflow-y-auto">
                {filteredTasks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                        <CalendarDays className="w-5 h-5 text-gray-500 mb-2 opacity-40" />
                        <p className="font-sans text-[13px] text-gray-500">
                            No upcoming events
                        </p>
                        <p className="font-sans text-[11px] text-gray-500 opacity-60 mt-0.5">
                            {viewMode === 'day'
                                ? 'Nothing scheduled for this day'
                                : 'Nothing scheduled for this week'}
                        </p>
                    </div>
                ) : (
                    <div>
                        {filteredTasks.map((task, index) => {
                            const statusInfo = getApprovalStatusConfig(
                                task.approvalStatus,
                            );
                            const dueDate = task.dueAt
                                ? new Date(task.dueAt)
                                : null;

                            return (
                                <React.Fragment key={task.id}>
                                    <button
                                        onClick={() => onTaskClick?.(task)}
                                        className={cn(
                                            'flex items-center gap-2.5 w-full text-left px-4 py-2.5',
                                            'transition-colors duration-150 cursor-pointer',
                                            'hover:bg-gray-50',
                                        )}
                                    >
                                        <span
                                            className={cn(
                                                'shrink-0',
                                                statusInfo.color,
                                            )}
                                        >
                                            {statusInfo.icon}
                                        </span>
                                        <div className="flex-1 min-w-0">
                                            <p className="font-sans text-[13px] font-medium text-gray-900 truncate">
                                                {task.name}
                                            </p>
                                            {task.project?.name && (
                                                <p className="font-sans text-[11px] text-gray-500 truncate">
                                                    {task.project.name}
                                                </p>
                                            )}
                                        </div>
                                        {dueDate && (
                                            <span className="font-sans text-[11px] text-gray-500 opacity-60 shrink-0 whitespace-nowrap tabular-nums">
                                                {dueDate.toLocaleDateString(
                                                    'en-US',
                                                    {
                                                        month: 'short',
                                                        day: 'numeric',
                                                    },
                                                )}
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
