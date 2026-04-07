'use client';

import React from 'react';
import { MessageCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { SearchTrigger } from '@/components/search/UniversalSearch';
import { useChatPanel } from '@/contexts/ChatPanelContext';
import { useTenantBranding } from '@/contexts/TenantBrandingContext';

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

function OrgLogo() {
    const { logoUrl, organizationName } = useTenantBranding();
    const initial = organizationName.charAt(0).toUpperCase() || '?';

    if (logoUrl) {
        return (
            <img
                src={logoUrl}
                alt={organizationName}
                className="h-12 w-12 rounded-xl object-cover"
            />
        );
    }

    return (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-(--accent) font-semibold text-lg">
            {initial}
        </div>
    );
}

export function DashboardHeader({
    userName,
    className,
    actions,
}: DashboardHeaderProps) {
    const greeting = getGreeting();
    const formattedDate = getFormattedDate();
    const { toggleChat } = useChatPanel();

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
            {/* Org logo + Greeting */}
            <div className="flex items-center gap-3">
                <OrgLogo />
                <div className="flex flex-col">
                    <h1 className="text-[14px] font-semibold text-[#1a1a2e] tracking-tight">
                        {greeting}, {userName}
                    </h1>
                    <span className="text-[12px] text-[#a1a1aa]">
                        {formattedDate}
                    </span>
                </div>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-1.5">
                <SearchTrigger />
                {actions}
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-dashboard-text-primary hover:bg-accent-hover relative"
                    title="Chat"
                    onClick={toggleChat}
                >
                    <MessageCircle className="h-5 w-5" />
                    {/* Unread indicator dot — static for now */}
                    <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-blue-500 ring-2 ring-background" />
                </Button>
                <NotificationBell />
            </div>
        </header>
    );
}
