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
import { Separator } from '@/components/ui/separator';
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
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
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
        icon: <CheckCircle2 className="w-3 h-3" />,
        color: 'text-[var(--status-complete)]',
    },
    IN_REVIEW: {
        icon: <Circle className="w-3 h-3" />,
        color: 'text-[var(--status-review)]',
    },
    CHANGES_REQUESTED: {
        icon: <Circle className="w-3 h-3" />,
        color: 'text-[var(--status-pending)]',
    },
};

const DEFAULT_STATUS = {
    icon: <Circle className="w-3 h-3" />,
    color: 'text-dashboard-text-muted',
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
                'bg-dashboard-surface rounded-xl border border-dashboard-border',
                'overflow-hidden flex flex-col',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(90,127,154,0.05)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-4.5 py-3 border-b border-dashboard-border">
                <h2 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                    My Agenda
                </h2>

                {/* Day / Week toggle */}
                <div className="flex items-center bg-muted/40 rounded-md p-0.5 gap-0.5">
                    <button
                        onClick={() => setViewMode('day')}
                        className={cn(
                            'px-2 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer',
                            viewMode === 'day'
                                ? 'bg-background shadow-sm text-dashboard-text-primary'
                                : 'text-dashboard-text-muted hover:text-dashboard-text-primary',
                        )}
                    >
                        Day
                    </button>
                    <button
                        onClick={() => setViewMode('week')}
                        className={cn(
                            'px-2 py-0.5 rounded text-[10px] font-medium transition-colors cursor-pointer',
                            viewMode === 'week'
                                ? 'bg-background shadow-sm text-dashboard-text-primary'
                                : 'text-dashboard-text-muted hover:text-dashboard-text-primary',
                        )}
                    >
                        Week
                    </button>
                </div>
            </div>

            {/* Date navigation */}
            <div className="flex items-center justify-between px-4.5 py-2 border-b border-dashboard-border">
                <button
                    onClick={() => navigate('prev')}
                    className={cn(
                        'p-1 rounded-md border border-dashboard-border',
                        'bg-dashboard-surface text-dashboard-text-muted',
                        'transition-colors hover:bg-accent-row-hover cursor-pointer',
                    )}
                >
                    <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] font-medium text-dashboard-text-muted">
                    {dateLabel}
                </span>
                <button
                    onClick={() => navigate('next')}
                    className={cn(
                        'p-1 rounded-md border border-dashboard-border',
                        'bg-dashboard-surface text-dashboard-text-muted',
                        'transition-colors hover:bg-accent-row-hover cursor-pointer',
                    )}
                >
                    <ChevronRight className="w-3.5 h-3.5" />
                </button>
            </div>

            {/* Agenda list */}
            <div className="flex-1 overflow-y-auto">
                {filteredTasks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                        <CalendarDays className="w-5 h-5 text-dashboard-text-muted mb-2 opacity-40" />
                        <p className="font-sans text-[12px] text-dashboard-text-muted">
                            No upcoming events
                        </p>
                        <p className="font-sans text-[10px] text-dashboard-text-faint mt-0.5">
                            {viewMode === 'day'
                                ? 'Nothing scheduled for this day'
                                : 'Nothing scheduled for this week'}
                        </p>
                    </div>
                ) : (
                    <div>
                        {filteredTasks.map((task, index) => {
                            const statusInfo =
                                STATUS_ICON_MAP[task.approvalStatus] ??
                                DEFAULT_STATUS;
                            const dueDate = task.dueAt
                                ? new Date(task.dueAt)
                                : null;

                            return (
                                <React.Fragment key={task.id}>
                                    <button
                                        onClick={() => onTaskClick?.(task)}
                                        className={cn(
                                            'flex items-center gap-2.5 w-full text-left px-4.5 py-2.5',
                                            'transition-colors duration-150 cursor-pointer',
                                            'hover:bg-accent-row-hover',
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
                                            <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary truncate">
                                                {task.name}
                                            </p>
                                            {task.project?.name && (
                                                <p className="font-sans text-[10px] text-dashboard-text-muted truncate">
                                                    {task.project.name}
                                                </p>
                                            )}
                                        </div>
                                        {dueDate && (
                                            <span className="font-sans text-[9px] text-dashboard-text-faint shrink-0 whitespace-nowrap">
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
                                        <Separator className="bg-dashboard-border-light" />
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
