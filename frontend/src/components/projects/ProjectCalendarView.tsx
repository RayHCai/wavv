'use client';

import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { parseDateOnly } from '@/lib/dateUtils';
import { type Task } from '@/lib/api';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { ChevronLeft, ChevronRight, User } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ProjectCalendarViewProps {
    tasks: Task[];
    compact?: boolean; // When true, uses a simplified layout without task name column
    currentUserId?: string; // For "My Tasks" filter
}

type ViewMode = 'week' | 'month';

/** Determine Gantt-style progress status for a task */
function getProgressStatus(
    task: Task,
    now: Date,
): 'complete' | 'in-progress' | 'behind' {
    if (task.approvalStatus === 'COMPLETED') return 'complete';
    if (task.dueAt) {
        const due = parseDateOnly(task.dueAt);
        due.setHours(23, 59, 59, 999);
        if (now > due) return 'behind';
    }
    return 'in-progress';
}

const PROGRESS_COLORS = {
    complete: {
        bg: 'bg-emerald-500',
        bgLight: 'bg-emerald-50',
        border: 'border-emerald-500/30',
        text: 'text-emerald-700',
        hex: '#10b981',
    },
    'in-progress': {
        bg: 'bg-blue-500',
        bgLight: 'bg-blue-50',
        border: 'border-blue-500/30',
        text: 'text-blue-700',
        hex: '#3b82f6',
    },
    behind: {
        bg: 'bg-red-500',
        bgLight: 'bg-red-50',
        border: 'border-red-500/30',
        text: 'text-red-700',
        hex: '#ef4444',
    },
} as const;

const PROGRESS_LABELS = {
    complete: 'Complete',
    'in-progress': 'In Progress',
    behind: 'Behind Schedule',
} as const;

/** Check if a task is assigned to a specific user via approvalChain */
function isAssignedToUser(task: Task, userId: string): boolean {
    if (!task.approvalChain) return false;
    return task.approvalChain.some((e) => e.user?.id === userId);
}

export function ProjectCalendarView({
    tasks,
    compact = false,
    currentUserId,
}: ProjectCalendarViewProps) {
    const [viewMode, setViewMode] = useState<ViewMode>('month');
    const [currentDate, setCurrentDate] = useState(new Date());
    const [myTasksOnly, setMyTasksOnly] = useState(false);

    const now = useMemo(() => new Date(), []);

    // Filter tasks: only those with due dates, optionally filtered by current user
    const filteredTasks = useMemo(() => {
        let result = tasks.filter((task) => task.dueAt);
        if (myTasksOnly && currentUserId) {
            result = result.filter((task) =>
                isAssignedToUser(task, currentUserId),
            );
        }
        return result;
    }, [tasks, myTasksOnly, currentUserId]);

    // Generate current week dates (Sunday-first)
    const weekDates = useMemo(() => {
        const currentDay = currentDate.getDay();
        const sunday = new Date(currentDate);
        sunday.setDate(currentDate.getDate() - currentDay);

        return Array.from({ length: 7 }, (_, i) => {
            const date = new Date(sunday);
            date.setDate(sunday.getDate() + i);
            return date;
        });
    }, [currentDate]);

    // Generate month dates (including padding days from previous/next month)
    const monthDates = useMemo(() => {
        const year = currentDate.getFullYear();
        const month = currentDate.getMonth();

        const firstDay = new Date(year, month, 1);
        const firstDayOfWeek = firstDay.getDay();
        // Sunday-first: getDay() returns 0 for Sunday, so offset is already correct
        const offset = firstDayOfWeek;
        const startDate = new Date(firstDay);
        startDate.setDate(startDate.getDate() - offset);

        return Array.from({ length: 42 }, (_, i) => {
            const date = new Date(startDate);
            date.setDate(startDate.getDate() + i);
            return date;
        });
    }, [currentDate]);

    const weeks = useMemo(() => {
        const chunks = [];
        for (let i = 0; i < monthDates.length; i += 7) {
            chunks.push(monthDates.slice(i, i + 7));
        }
        return chunks;
    }, [monthDates]);

    const getWeekLayout = (weekDates: Date[]) => {
        const weekStart = new Date(weekDates[0]);
        weekStart.setHours(0, 0, 0, 0);
        const weekEnd = new Date(weekDates[6]);
        weekEnd.setHours(23, 59, 59, 999);

        // Filter tasks visible in this week
        const weekTasks = filteredTasks.filter((task) => {
            if (!task.dueAt) return false;
            const taskStart = new Date(task.createdAt);
            const taskEnd = parseDateOnly(task.dueAt);

            taskStart.setHours(0, 0, 0, 0);
            taskEnd.setHours(23, 59, 59, 999);
            if (taskStart > taskEnd) taskStart.setTime(taskEnd.getTime());

            return taskEnd >= weekStart && taskStart <= weekEnd;
        });

        // Sort: earlier start => top, longer => top
        weekTasks.sort((a, b) => {
            const startA = new Date(a.createdAt).getTime();
            const startB = new Date(b.createdAt).getTime();
            if (startA !== startB) return startA - startB;
            return 0;
        });

        const slots: string[][] = [];
        const layout: {
            task: Task;
            startIdx: number;
            span: number;
            rowIndex: number;
        }[] = [];

        weekTasks.forEach((task) => {
            const taskStart = new Date(task.createdAt);
            const taskEnd = parseDateOnly(task.dueAt!);
            taskStart.setHours(0, 0, 0, 0);
            taskEnd.setHours(23, 59, 59, 999);
            if (taskStart > taskEnd) taskStart.setTime(taskEnd.getTime());

            let startIdx = 0;
            if (taskStart >= weekStart) {
                const diff = Math.floor(
                    (taskStart.getTime() - weekStart.getTime()) /
                        (24 * 3600 * 1000),
                );
                startIdx = Math.max(0, diff);
            }

            let endIdx = 6;
            if (taskEnd <= weekEnd) {
                const diff = Math.floor(
                    (taskEnd.getTime() - weekStart.getTime()) /
                        (24 * 3600 * 1000),
                );
                endIdx = Math.min(6, diff);
            }

            let rowIndex = 0;
            while (true) {
                if (!slots[rowIndex]) slots[rowIndex] = new Array(7).fill(null);

                let collision = false;
                for (let c = startIdx; c <= endIdx; c++) {
                    if (slots[rowIndex][c]) {
                        collision = true;
                        break;
                    }
                }

                if (!collision) {
                    for (let c = startIdx; c <= endIdx; c++) {
                        slots[rowIndex][c] = task.id;
                    }
                    layout.push({
                        task,
                        startIdx,
                        span: endIdx - startIdx + 1,
                        rowIndex,
                    });
                    break;
                }
                rowIndex++;
            }
        });

        return { layout, maxRows: slots.length };
    };

    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const today = new Date();

    const getTaskPosition = (task: Task) => {
        if (!task.dueAt) return null;

        const startDate = new Date(task.createdAt);
        const dueDate = parseDateOnly(task.dueAt);

        startDate.setHours(0, 0, 0, 0);
        dueDate.setHours(23, 59, 59, 999);

        if (startDate > dueDate) {
            startDate.setTime(dueDate.getTime());
            startDate.setHours(0, 0, 0, 0);
        }

        const startOfWeek = new Date(weekDates[0]);
        startOfWeek.setHours(0, 0, 0, 0);

        const endOfWeek = new Date(weekDates[6]);
        endOfWeek.setHours(23, 59, 59, 999);

        if (dueDate < startOfWeek || startDate > endOfWeek) return null;

        const visualStart = startDate < startOfWeek ? startOfWeek : startDate;
        const visualEnd = dueDate > endOfWeek ? endOfWeek : dueDate;

        const visualEndNormalized = new Date(visualEnd);
        visualEndNormalized.setHours(0, 0, 0, 0);

        const dayMs = 24 * 60 * 60 * 1000;
        const startIdx = Math.max(
            0,
            Math.floor((visualStart.getTime() - startOfWeek.getTime()) / dayMs),
        );
        const endIdx = Math.min(
            6,
            Math.floor(
                (visualEndNormalized.getTime() - startOfWeek.getTime()) / dayMs,
            ),
        );

        const span = endIdx - startIdx + 1;

        return {
            left: `${(startIdx * 100) / 7 + 0.5}%`,
            width: `${(span * 100) / 7 - 1}%`,
        };
    };

    const isToday = (date: Date) => {
        return (
            date.getDate() === today.getDate() &&
            date.getMonth() === today.getMonth() &&
            date.getFullYear() === today.getFullYear()
        );
    };

    const isCurrentMonth = (date: Date) => {
        return (
            date.getMonth() === currentDate.getMonth() &&
            date.getFullYear() === currentDate.getFullYear()
        );
    };

    return (
        <div className="w-full h-full border-none rounded-none bg-transparent shadow-none overflow-hidden flex flex-col text-[12px]">
            {/* Header Controls */}
            <div className="px-1 py-1.5 flex items-center justify-between bg-transparent shrink-0">
                <div className="flex items-center gap-2">
                    <button
                        onClick={() => {
                            const newDate = new Date(currentDate);
                            if (viewMode === 'week') {
                                newDate.setDate(newDate.getDate() - 7);
                            } else {
                                newDate.setMonth(newDate.getMonth() - 1);
                            }
                            setCurrentDate(newDate);
                        }}
                        className="p-1 rounded-md border border-[#e4e4e7] bg-white text-[#71717a] transition-colors hover:bg-[#f4f4f5] cursor-pointer"
                    >
                        <ChevronLeft className="w-3.5 h-3.5" />
                    </button>

                    <span className="font-semibold text-sm text-[#1a1a2e] min-w-35 text-center">
                        {viewMode === 'week'
                            ? weekDates[0].toLocaleDateString('en-US', {
                                  month: 'long',
                                  year: 'numeric',
                              })
                            : currentDate.toLocaleDateString('en-US', {
                                  month: 'long',
                                  year: 'numeric',
                              })}
                    </span>

                    <button
                        onClick={() => {
                            const newDate = new Date(currentDate);
                            if (viewMode === 'week') {
                                newDate.setDate(newDate.getDate() + 7);
                            } else {
                                newDate.setMonth(newDate.getMonth() + 1);
                            }
                            setCurrentDate(newDate);
                        }}
                        className="p-1 rounded-md border border-[#e4e4e7] bg-white text-[#71717a] transition-colors hover:bg-[#f4f4f5] cursor-pointer"
                    >
                        <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                </div>

                <div className="flex items-center gap-2.5">
                    {/* Legend */}
                    <div className="hidden md:flex items-center gap-2.5">
                        {(
                            Object.keys(PROGRESS_COLORS) as Array<
                                keyof typeof PROGRESS_COLORS
                            >
                        ).map((key) => (
                            <div
                                key={key}
                                className="flex items-center gap-1.5"
                            >
                                <div
                                    className="w-2 h-2 rounded-sm"
                                    style={{
                                        backgroundColor:
                                            PROGRESS_COLORS[key].hex,
                                    }}
                                />
                                <span className="text-[9px] text-[#71717a] whitespace-nowrap">
                                    {PROGRESS_LABELS[key]}
                                </span>
                            </div>
                        ))}
                    </div>

                    {/* My Tasks toggle */}
                    {currentUserId && (
                        <Button
                            variant={myTasksOnly ? 'default' : 'outline'}
                            size="sm"
                            onClick={() => setMyTasksOnly((v) => !v)}
                            className={cn(
                                'h-7 gap-1.5 text-[10px] font-medium cursor-pointer',
                                myTasksOnly
                                    ? 'bg-[var(--accent-500)] hover:bg-[var(--accent-500)]/90 text-white border-[var(--accent-500)]'
                                    : 'border-[#e4e4e7] text-[#71717a] hover:text-[#1a1a2e] hover:border-[var(--accent-500)] hover:bg-[var(--accent-500)]/5',
                            )}
                        >
                            <User className="h-3 w-3" />
                            My Tasks
                        </Button>
                    )}

                    <button
                        onClick={() => setCurrentDate(new Date())}
                        className="px-2.5 py-1 rounded-md border border-[#e4e4e7] bg-white text-[#71717a] text-[10px] font-medium transition-colors hover:bg-[#f4f4f5] cursor-pointer"
                    >
                        Today
                    </button>
                    <div className="flex items-center bg-muted/40 rounded-md p-0.5 gap-0.5">
                        <button
                            onClick={() => setViewMode('week')}
                            className={cn(
                                'px-2.5 py-1 rounded text-[10px] font-medium transition-colors cursor-pointer',
                                viewMode === 'week'
                                    ? 'bg-white shadow-sm text-[#1a1a2e]'
                                    : 'text-[#71717a] hover:text-[#1a1a2e]',
                            )}
                        >
                            Week
                        </button>
                        <button
                            onClick={() => setViewMode('month')}
                            className={cn(
                                'px-2.5 py-1 rounded text-[10px] font-medium transition-colors cursor-pointer',
                                viewMode === 'month'
                                    ? 'bg-white shadow-sm text-[#1a1a2e]'
                                    : 'text-[#71717a] hover:text-[#1a1a2e]',
                            )}
                        >
                            Month
                        </button>
                    </div>
                </div>
            </div>

            {/* Mobile Legend (shown below header on small screens) */}
            <div className="flex md:hidden items-center gap-3 px-1 pb-2 shrink-0">
                {(
                    Object.keys(PROGRESS_COLORS) as Array<
                        keyof typeof PROGRESS_COLORS
                    >
                ).map((key) => (
                    <div key={key} className="flex items-center gap-1.5">
                        <div
                            className="w-2 h-2 rounded-sm"
                            style={{
                                backgroundColor: PROGRESS_COLORS[key].hex,
                            }}
                        />
                        <span className="text-[9px] text-[#71717a] whitespace-nowrap">
                            {PROGRESS_LABELS[key]}
                        </span>
                    </div>
                ))}
            </div>

            {/* Calendar Grid */}
            <div className="relative flex-1 overflow-y-auto">
                {viewMode === 'week' ? (
                    <>
                        {/* Week View - Timeline Header */}
                        <div
                            className={cn(
                                'border-b border-[#e4e4e7] sticky top-0 z-20 bg-white',
                                compact
                                    ? 'grid grid-cols-7'
                                    : 'grid grid-cols-[188px_1fr]',
                            )}
                        >
                            {!compact && (
                                <div className="p-4 flex items-end font-medium text-[10px] text-[#71717a] uppercase tracking-wider border-r border-[#e4e4e7]">
                                    Task Name
                                </div>
                            )}
                            <div
                                className={cn(
                                    compact
                                        ? 'contents'
                                        : 'grid grid-cols-7 flex-1',
                                )}
                            >
                                {weekDates.map((date, i) => {
                                    const isTodayDate = isToday(date);
                                    return (
                                        <div
                                            key={i}
                                            className={cn(
                                                'flex flex-col items-center justify-center py-2 px-2 border-r border-[#e4e4e7]/40 text-sm last:border-0 relative min-w-0',
                                                (i === 0 || i === 6) &&
                                                    'bg-[#fafafa]',
                                                isTodayDate &&
                                                    'bg-[rgba(0,0,0,0.03)]',
                                            )}
                                        >
                                            {isTodayDate && (
                                                <div className="absolute top-0 left-0 right-0 h-0.5 bg-[var(--accent-500)]" />
                                            )}
                                            <span
                                                className={cn(
                                                    'text-[10px] font-medium mb-1 whitespace-nowrap uppercase tracking-wider',
                                                    isTodayDate
                                                        ? 'text-[var(--accent-500)]'
                                                        : 'text-[#71717a]',
                                                )}
                                            >
                                                {days[i]}
                                            </span>
                                            <div
                                                className={cn(
                                                    'h-6 w-6 rounded-full flex items-center justify-center text-xs font-semibold transition-colors',
                                                    isTodayDate
                                                        ? 'bg-[var(--accent-500)] text-white'
                                                        : 'text-[#1a1a2e]',
                                                )}
                                            >
                                                {date.getDate()}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Week View - Task Rows */}
                        <div className="divide-y divide-[#e4e4e7]/30 relative bg-white min-h-[225px]">
                            {/* Background Grid Lines */}
                            <div
                                className={cn(
                                    'absolute inset-0 pointer-events-none z-0',
                                    compact
                                        ? 'grid grid-cols-7'
                                        : 'grid grid-cols-[188px_1fr]',
                                )}
                            >
                                {!compact && (
                                    <div className="border-r border-[#e4e4e7]/40 h-full bg-[#fafafa]" />
                                )}
                                <div
                                    className={cn(
                                        compact
                                            ? 'contents'
                                            : 'grid grid-cols-7 h-full flex-1',
                                    )}
                                >
                                    {weekDates.map((date, i) => (
                                        <div
                                            key={i}
                                            className={cn(
                                                'border-r border-[#e4e4e7]/40 h-full last:border-0',
                                                (i === 0 || i === 6) &&
                                                    'bg-[#fafafa]',
                                                isToday(date) &&
                                                    'bg-[rgba(0,0,0,0.03)]',
                                            )}
                                        />
                                    ))}
                                </div>
                            </div>

                            {filteredTasks.length === 0 ? (
                                <div className="absolute inset-0 flex flex-col items-center justify-center text-muted-foreground z-10">
                                    <p className="mb-2">
                                        {myTasksOnly
                                            ? 'No tasks assigned to you'
                                            : 'No tasks with due dates'}
                                    </p>
                                    <p className="text-xs opacity-60">
                                        Tasks with due dates will appear here
                                    </p>
                                </div>
                            ) : (
                                <div className="relative z-10">
                                    {filteredTasks.map((task) => {
                                        const position = getTaskPosition(task);
                                        if (!position) return null;
                                        const status = getProgressStatus(
                                            task,
                                            now,
                                        );
                                        const colors = PROGRESS_COLORS[status];

                                        return (
                                            <div
                                                key={task.id}
                                                className={cn(
                                                    'min-h-[44px] relative group hover:bg-muted/30 transition-colors border-b border-border/40 last:border-0',
                                                    compact
                                                        ? 'grid grid-cols-7'
                                                        : 'grid grid-cols-[188px_1fr]',
                                                )}
                                            >
                                                {!compact && (
                                                    <div className="px-4 py-3 flex flex-col justify-center border-r border-border/40 bg-background/40 backdrop-blur-[1px]">
                                                        <span className="font-medium text-sm text-foreground truncate">
                                                            {task.name}
                                                        </span>
                                                        <div className="flex items-center gap-2 mt-1.5">
                                                            <TooltipProvider>
                                                                <Tooltip>
                                                                    <TooltipTrigger>
                                                                        <div className="flex -space-x-2">
                                                                            {(
                                                                                task.approvalChain ??
                                                                                []
                                                                            )
                                                                                .filter(
                                                                                    (
                                                                                        e,
                                                                                    ) =>
                                                                                        e.role ===
                                                                                            'PREPARER' &&
                                                                                        e.user,
                                                                                )
                                                                                .map(
                                                                                    (
                                                                                        e,
                                                                                    ) =>
                                                                                        e.user!,
                                                                                )
                                                                                .slice(
                                                                                    0,
                                                                                    3,
                                                                                )
                                                                                .map(
                                                                                    (
                                                                                        user,
                                                                                        i,
                                                                                    ) => (
                                                                                        <Avatar
                                                                                            key={
                                                                                                i
                                                                                            }
                                                                                            className="h-5 w-5 border-2 border-background ring-1 ring-border/50"
                                                                                        >
                                                                                            <AvatarFallback className="text-[9px] bg-primary/10 text-primary">
                                                                                                {user
                                                                                                    .firstName?.[0] ||
                                                                                                    user.email[0].toUpperCase()}
                                                                                            </AvatarFallback>
                                                                                        </Avatar>
                                                                                    ),
                                                                                )}
                                                                            {(
                                                                                task.approvalChain ??
                                                                                []
                                                                            ).filter(
                                                                                (
                                                                                    e,
                                                                                ) =>
                                                                                    e.role ===
                                                                                        'PREPARER' &&
                                                                                    e.user,
                                                                            )
                                                                                .length ===
                                                                                0 && (
                                                                                <div className="h-5 w-5 rounded-full bg-muted border-2 border-background flex items-center justify-center text-[9px] text-muted-foreground">
                                                                                    ?
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </TooltipTrigger>
                                                                    <TooltipContent>
                                                                        <p>
                                                                            Assigned
                                                                            to:{' '}
                                                                            {(
                                                                                task.approvalChain ??
                                                                                []
                                                                            )
                                                                                .filter(
                                                                                    (
                                                                                        e,
                                                                                    ) =>
                                                                                        e.role ===
                                                                                            'PREPARER' &&
                                                                                        e.user,
                                                                                )
                                                                                .map(
                                                                                    (
                                                                                        e,
                                                                                    ) =>
                                                                                        e
                                                                                            .user!
                                                                                            .firstName,
                                                                                )
                                                                                .join(
                                                                                    ', ',
                                                                                ) ||
                                                                                'Unassigned'}
                                                                        </p>
                                                                    </TooltipContent>
                                                                </Tooltip>
                                                            </TooltipProvider>
                                                            <span
                                                                className={cn(
                                                                    'text-[10px] font-medium px-1.5 py-0.5 rounded',
                                                                    colors.bgLight,
                                                                    colors.text,
                                                                )}
                                                            >
                                                                {
                                                                    PROGRESS_LABELS[
                                                                        status
                                                                    ]
                                                                }
                                                            </span>
                                                        </div>
                                                    </div>
                                                )}
                                                <div
                                                    className={cn(
                                                        'relative h-full w-full py-2',
                                                        compact && 'col-span-7',
                                                    )}
                                                >
                                                    {/* Task Bar */}
                                                    <TooltipProvider>
                                                        <Tooltip>
                                                            <TooltipTrigger
                                                                asChild
                                                            >
                                                                <div
                                                                    className="absolute top-1/2 -translate-y-1/2 h-7 rounded-md flex items-center shadow-sm cursor-pointer transition-all hover:scale-[1.01] hover:shadow-md ring-1 ring-black/5 group-hover:z-10"
                                                                    style={{
                                                                        ...position,
                                                                        backgroundColor: `${colors.hex}20`,
                                                                        borderLeft: `3px solid ${colors.hex}`,
                                                                    }}
                                                                >
                                                                    <div className="px-3 flex items-center gap-1.5 w-full overflow-hidden">
                                                                        <div
                                                                            className="w-1.5 h-1.5 rounded-full shrink-0"
                                                                            style={{
                                                                                backgroundColor:
                                                                                    colors.hex,
                                                                            }}
                                                                        />
                                                                        <span
                                                                            className="text-xs font-semibold truncate relative z-10"
                                                                            style={{
                                                                                color: colors.hex,
                                                                            }}
                                                                        >
                                                                            {
                                                                                task.name
                                                                            }
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </TooltipTrigger>
                                                            <TooltipContent>
                                                                <div className="text-xs">
                                                                    <p className="font-semibold mb-1">
                                                                        {
                                                                            task.name
                                                                        }
                                                                    </p>
                                                                    <p className="text-muted-foreground">
                                                                        Status:{' '}
                                                                        {
                                                                            PROGRESS_LABELS[
                                                                                status
                                                                            ]
                                                                        }
                                                                    </p>
                                                                    <p className="text-muted-foreground">
                                                                        Due:{' '}
                                                                        {parseDateOnly(
                                                                            task.dueAt!,
                                                                        ).toLocaleDateString()}
                                                                    </p>
                                                                    {task
                                                                        .project
                                                                        ?.description && (
                                                                        <p className="text-muted-foreground">
                                                                            Project:{' '}
                                                                            {
                                                                                task
                                                                                    .project
                                                                                    .description
                                                                            }
                                                                        </p>
                                                                    )}
                                                                </div>
                                                            </TooltipContent>
                                                        </Tooltip>
                                                    </TooltipProvider>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </>
                ) : (
                    <>
                        {/* Month View */}
                        <div className="h-full flex flex-col">
                            {/* Month View Header - Days of Week */}
                            <div className="grid grid-cols-7 border-b border-[#e4e4e7] z-20 bg-white shrink-0">
                                {[
                                    'SUN',
                                    'MON',
                                    'TUE',
                                    'WED',
                                    'THU',
                                    'FRI',
                                    'SAT',
                                ].map((day, i) => (
                                    <div
                                        key={i}
                                        className="py-2 px-2 text-center"
                                    >
                                        <span className="text-[10px] font-medium text-[#71717a] uppercase tracking-wider">
                                            {day}
                                        </span>
                                    </div>
                                ))}
                            </div>

                            {/* Month View Grid */}
                            <div className="flex flex-col flex-1 min-h-0">
                                {weeks.map((week, weekIndex) => {
                                    const { layout } = getWeekLayout(week);

                                    return (
                                        <div
                                            key={weekIndex}
                                            className="relative border-b border-[#e4e4e7]/50 flex-1 w-full min-h-0 overflow-hidden"
                                        >
                                            {/* Grid Background (Days) */}
                                            <div className="absolute inset-0 grid grid-cols-7 z-0 pointer-events-none">
                                                {week.map((date, i) => {
                                                    const isCurrentMonthDay =
                                                        isCurrentMonth(date);
                                                    const isTodayDate =
                                                        isToday(date);
                                                    const isWeekend =
                                                        date.getDay() === 0 ||
                                                        date.getDay() === 6;

                                                    return (
                                                        <div
                                                            key={i}
                                                            className={cn(
                                                                'border-r border-[#e4e4e7]/40 h-full p-1.5 last:border-r-0 transition-colors',
                                                                !isCurrentMonthDay
                                                                    ? 'bg-[#f9f9f9] text-[#a1a1aa]'
                                                                    : 'bg-transparent',
                                                                isWeekend &&
                                                                    isCurrentMonthDay &&
                                                                    'bg-[#fafafa]',
                                                            )}
                                                        >
                                                            <div className="flex justify-start">
                                                                <div
                                                                    className={cn(
                                                                        'h-5 w-5 rounded-sm flex items-center justify-start pl-0.5 text-[11px] font-medium transition-colors',
                                                                        isTodayDate &&
                                                                            'text-[var(--accent-500)] font-semibold',
                                                                        !isTodayDate &&
                                                                            isCurrentMonthDay &&
                                                                            'text-[#1a1a2e]',
                                                                        !isTodayDate &&
                                                                            !isCurrentMonthDay &&
                                                                            'text-[#a1a1aa]/50',
                                                                    )}
                                                                >
                                                                    {date.getDate()}
                                                                </div>
                                                            </div>
                                                            {isTodayDate && (
                                                                <div className="absolute inset-0 border-[1.5px] border-[var(--accent-500)]/20 pointer-events-none bg-[rgba(0,0,0,0.03)]" />
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>

                                            {/* Tasks Layer */}
                                            <div className="relative z-10 w-full mt-7 pb-1">
                                                {layout.map(
                                                    ({
                                                        task,
                                                        startIdx,
                                                        span,
                                                        rowIndex,
                                                    }) => {
                                                        const status =
                                                            getProgressStatus(
                                                                task,
                                                                now,
                                                            );
                                                        const colors =
                                                            PROGRESS_COLORS[
                                                                status
                                                            ];
                                                        return (
                                                            <div
                                                                key={`${task.id}-${weekIndex}`}
                                                                className="absolute h-[15px] transition-all hover:z-20 group"
                                                                style={{
                                                                    left: `${(startIdx * 100) / 7}%`,
                                                                    width: `${(span * 100) / 7}%`,
                                                                    top: `${rowIndex * 22}px`,
                                                                }}
                                                            >
                                                                <div className="px-0.5 h-full w-full">
                                                                    <TooltipProvider>
                                                                        <Tooltip>
                                                                            <TooltipTrigger
                                                                                asChild
                                                                            >
                                                                                <div
                                                                                    className="h-full w-full rounded-[3px] px-1.5 flex items-center shadow-sm cursor-pointer hover:shadow-md transition-all border overflow-hidden bg-card/80 backdrop-blur-sm border-l-[3px]"
                                                                                    style={{
                                                                                        borderLeftColor:
                                                                                            colors.hex,
                                                                                    }}
                                                                                >
                                                                                    <span className="text-[10px] font-medium truncate text-foreground/90 flex items-center gap-1">
                                                                                        <div
                                                                                            className="w-1 h-1 rounded-full shrink-0"
                                                                                            style={{
                                                                                                backgroundColor:
                                                                                                    colors.hex,
                                                                                            }}
                                                                                        />
                                                                                        {
                                                                                            task.name
                                                                                        }
                                                                                    </span>
                                                                                </div>
                                                                            </TooltipTrigger>
                                                                            <TooltipContent>
                                                                                <div className="text-xs">
                                                                                    <p className="font-semibold mb-1">
                                                                                        {
                                                                                            task.name
                                                                                        }
                                                                                    </p>
                                                                                    <p className="text-muted-foreground">
                                                                                        Status:{' '}
                                                                                        {
                                                                                            PROGRESS_LABELS[
                                                                                                status
                                                                                            ]
                                                                                        }
                                                                                    </p>
                                                                                    <p className="text-muted-foreground">
                                                                                        Due:{' '}
                                                                                        {parseDateOnly(
                                                                                            task.dueAt!,
                                                                                        ).toLocaleDateString()}
                                                                                    </p>
                                                                                    {task
                                                                                        .project
                                                                                        ?.description && (
                                                                                        <p className="text-muted-foreground">
                                                                                            Project:{' '}
                                                                                            {
                                                                                                task
                                                                                                    .project
                                                                                                    .description
                                                                                            }
                                                                                        </p>
                                                                                    )}
                                                                                </div>
                                                                            </TooltipContent>
                                                                        </Tooltip>
                                                                    </TooltipProvider>
                                                                </div>
                                                            </div>
                                                        );
                                                    },
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
