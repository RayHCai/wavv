'use client';

import React, { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DashboardTask } from '@/lib/api';

interface MyAgendaCardProps {
    calendarTasks: DashboardTask[];
    onTaskClick?: (task: DashboardTask) => void;
    className?: string;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isSameDay(d1: Date, d2: Date): boolean {
    return (
        d1.getFullYear() === d2.getFullYear() &&
        d1.getMonth() === d2.getMonth() &&
        d1.getDate() === d2.getDate()
    );
}

export function MyAgendaCard({
    calendarTasks: _calendarTasks,
    onTaskClick: _onTaskClick,
    className,
}: MyAgendaCardProps) {
    const [currentDate, setCurrentDate] = useState(() => new Date());

    const today = useMemo(() => new Date(), []);

    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const monthLabel = currentDate.toLocaleDateString('en-US', {
        month: 'long',
        year: 'numeric',
    });

    // Build the calendar grid
    const calendarDays = useMemo(() => {
        const firstDay = new Date(year, month, 1);
        const lastDay = new Date(year, month + 1, 0);
        const startDayOfWeek = firstDay.getDay(); // 0 = Sunday
        const daysInMonth = lastDay.getDate();

        // Previous month trailing days
        const prevMonthLastDay = new Date(year, month, 0).getDate();
        const days: { day: number; currentMonth: boolean; date: Date }[] = [];

        for (let i = startDayOfWeek - 1; i >= 0; i--) {
            const d = prevMonthLastDay - i;
            days.push({
                day: d,
                currentMonth: false,
                date: new Date(year, month - 1, d),
            });
        }

        // Current month days
        for (let d = 1; d <= daysInMonth; d++) {
            days.push({
                day: d,
                currentMonth: true,
                date: new Date(year, month, d),
            });
        }

        // Next month leading days to fill the grid
        const remaining = 7 - (days.length % 7);
        if (remaining < 7) {
            for (let d = 1; d <= remaining; d++) {
                days.push({
                    day: d,
                    currentMonth: false,
                    date: new Date(year, month + 1, d),
                });
            }
        }

        return days;
    }, [year, month]);

    const navigate = (direction: 'prev' | 'next') => {
        setCurrentDate((prev) => {
            const d = new Date(prev);
            d.setMonth(d.getMonth() + (direction === 'prev' ? -1 : 1));
            return d;
        });
    };

    const goToToday = () => setCurrentDate(new Date());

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
                    Calendar
                </h2>
                <button
                    onClick={goToToday}
                    className="px-2 py-0.5 rounded text-[11px] font-medium text-gray-500 hover:text-gray-900 hover:bg-gray-50 transition-colors cursor-pointer"
                >
                    Today
                </button>
            </div>

            {/* Month navigation */}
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
                <span className="text-[12px] font-medium text-gray-700 tabular-nums">
                    {monthLabel}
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

            {/* Calendar grid */}
            <div className="flex-1 px-3 py-3">
                {/* Day-of-week headers */}
                <div className="grid grid-cols-7 mb-1">
                    {DAY_LABELS.map((label) => (
                        <div
                            key={label}
                            className="text-center text-[10px] font-medium text-gray-400 uppercase tracking-wider py-1"
                        >
                            {label}
                        </div>
                    ))}
                </div>

                {/* Day cells */}
                <div className="grid grid-cols-7">
                    {calendarDays.map((cell, index) => {
                        const isToday = isSameDay(cell.date, today);
                        return (
                            <div
                                key={index}
                                className="flex items-center justify-center py-1.5"
                            >
                                <span
                                    className={cn(
                                        'w-7 h-7 flex items-center justify-center rounded-full text-[12px] tabular-nums',
                                        cell.currentMonth
                                            ? 'text-gray-900'
                                            : 'text-gray-300',
                                        isToday &&
                                            'bg-gray-900 text-white font-semibold',
                                    )}
                                >
                                    {cell.day}
                                </span>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
