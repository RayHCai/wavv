'use client';

import React, { useState, useMemo } from 'react';
import {
    ChevronLeft,
    ChevronRight,
    Circle,
    CheckCircle2,
    CalendarDays,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DashboardTask } from '@/lib/api';

type ViewMode = 'day' | 'week';

interface MyAgendaCardProps {
    calendarTasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    className?: string;
}

function isSameDay(d1: Date, d2: Date): boolean {
    return (
        d1.getFullYear() === d2.getFullYear() &&
        d1.getMonth() === d2.getMonth() &&
        d1.getDate() === d2.getDate()
    );
}

function isInWeek(date: Date, weekStart: Date): boolean {
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 7);
    return date >= weekStart && date < weekEnd;
}

function getWeekStart(date: Date): Date {
    const d = new Date(date);
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1); // Monday start
    d.setDate(diff);
    d.setHours(0, 0, 0, 0);
    return d;
}

function formatDate(date: Date): string {
    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        weekday: 'short',
    });
}

function formatWeekRange(weekStart: Date): string {
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    const startStr = weekStart.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
    });
    const endStr = weekEnd.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
    });
    return `${startStr} – ${endStr}`;
}

const STATUS_ICON_MAP: Record<
    string,
    { icon: React.ReactNode; color: string }
> = {
    APPROVED: {
        icon: <CheckCircle2 className="w-3.5 h-3.5" />,
        color: 'text-emerald-500',
    },
    IN_REVIEW: {
        icon: <Circle className="w-3.5 h-3.5" />,
        color: 'text-blue-500',
    },
    CHANGES_REQUESTED: {
        icon: <Circle className="w-3.5 h-3.5" />,
        color: 'text-amber-500',
    },
};

const DEFAULT_STATUS = {
    icon: <Circle className="w-3.5 h-3.5" />,
    color: 'text-[var(--dashboard-text-muted)]',
};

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
            ? formatDate(currentDate)
            : formatWeekRange(getWeekStart(currentDate));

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
                    My Agenda
                </h2>

                {/* Day / Week toggle */}
                <div className="flex items-center bg-muted/40 rounded-md p-0.5 gap-0.5">
                    <button
                        onClick={() => setViewMode('day')}
                        className={cn(
                            'px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer',
                            viewMode === 'day'
                                ? 'bg-background shadow-sm text-[var(--dashboard-text-primary)]'
                                : 'text-[var(--dashboard-text-muted)] hover:text-[var(--dashboard-text-primary)]',
                        )}
                    >
                        Day
                    </button>
                    <button
                        onClick={() => setViewMode('week')}
                        className={cn(
                            'px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer',
                            viewMode === 'week'
                                ? 'bg-background shadow-sm text-[var(--dashboard-text-primary)]'
                                : 'text-[var(--dashboard-text-muted)] hover:text-[var(--dashboard-text-primary)]',
                        )}
                    >
                        Week
                    </button>
                </div>
            </div>

            {/* Date navigation */}
            <div className="flex items-center justify-between px-5 py-2.5 border-b border-[var(--dashboard-border)]">
                <button
                    onClick={() => navigate('prev')}
                    className="p-1 rounded-md hover:bg-[var(--accent-hover)] transition-colors cursor-pointer text-[var(--dashboard-text-muted)]"
                >
                    <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-[12px] font-medium text-[var(--dashboard-text-primary)]">
                    {dateLabel}
                </span>
                <button
                    onClick={() => navigate('next')}
                    className="p-1 rounded-md hover:bg-[var(--accent-hover)] transition-colors cursor-pointer text-[var(--dashboard-text-muted)]"
                >
                    <ChevronRight className="w-4 h-4" />
                </button>
            </div>

            {/* Agenda list */}
            <div className="flex-1 overflow-y-auto px-2 py-2">
                {filteredTasks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                        <CalendarDays className="w-8 h-8 text-[var(--dashboard-text-muted)] mb-2 opacity-40" />
                        <p className="text-[12px] font-medium text-[var(--dashboard-text-muted)]">
                            No upcoming events
                        </p>
                        <p className="text-[11px] text-[var(--dashboard-text-muted)] mt-0.5 opacity-70">
                            {viewMode === 'day'
                                ? 'Nothing scheduled for this day'
                                : 'Nothing scheduled for this week'}
                        </p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-0.5">
                        {filteredTasks.map((task) => {
                            const statusInfo =
                                STATUS_ICON_MAP[task.approvalStatus] ??
                                DEFAULT_STATUS;
                            const dueDate = task.dueAt
                                ? new Date(task.dueAt)
                                : null;

                            return (
                                <button
                                    key={task.id}
                                    onClick={() => onTaskClick?.(task)}
                                    className={cn(
                                        'flex items-center gap-3 w-full text-left px-3 py-2.5 rounded-lg',
                                        'transition-colors duration-150 cursor-pointer',
                                        'hover:bg-[var(--accent-hover)]',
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
                                        <p className="text-[12px] font-medium text-[var(--dashboard-text-primary)] truncate">
                                            {task.name}
                                        </p>
                                        {task.project?.name && (
                                            <p className="text-[10px] text-[var(--dashboard-text-muted)] truncate mt-0.5">
                                                {task.project.name}
                                            </p>
                                        )}
                                    </div>
                                    {dueDate && (
                                        <span className="text-[10px] text-[var(--dashboard-text-muted)] shrink-0 whitespace-nowrap">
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
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
