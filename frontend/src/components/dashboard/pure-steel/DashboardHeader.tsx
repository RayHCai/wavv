'use client';

import React from 'react';
import { cn } from '@/lib/utils';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { SearchTrigger } from '@/components/search/UniversalSearch';

interface DashboardHeaderProps {
    userName: string;
    className?: string;
    /** Extra buttons rendered between the search trigger and the notification bell */
    actions?: React.ReactNode;
}

function getGreeting(): string {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
}

function getFormattedDate(): string {
    const date = new Date();
    return date.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
    });
}

export function DashboardHeader({
    userName,
    className,
    actions,
}: DashboardHeaderProps) {
    const greeting = getGreeting();
    const formattedDate = getFormattedDate();

    return (
        <header
            className={cn(
                'sticky top-0 z-10 flex items-center justify-between',
                'px-5 py-2',
                'bg-white',
                'border-b border-[#e4e4e7]',
                className,
            )}
        >
            {/* Greeting */}
            <div className="flex items-center gap-3">
                <h1 className="text-[14px] font-semibold text-[#1a1a2e] tracking-tight">
                    {greeting}, {userName}
                </h1>
                <span className="text-[12px] text-[#a1a1aa]">
                    {formattedDate}
                </span>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-1.5">
                <SearchTrigger />
                {actions}
                <NotificationBell />
            </div>
        </header>
    );
}
