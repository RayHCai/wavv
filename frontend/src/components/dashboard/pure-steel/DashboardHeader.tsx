'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { MessageCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { SearchTrigger } from '@/components/search/UniversalSearch';
import { useChatPanel } from '@/contexts/ChatPanelContext';
import { useTenantBranding } from '@/contexts/TenantBrandingContext';

const EASING = [0.22, 0.8, 0.26, 1] as const;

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

    if (!logoUrl) return null;

    return (
        <img
            src={logoUrl}
            alt={organizationName}
            className="h-12 w-12 rounded-xl object-cover"
        />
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
                'bg-[var(--paper-bg)]',
                'border-b border-[color:var(--border)]',
                className,
            )}
        >
            {/* Org logo + Greeting */}
            <motion.div
                className="flex items-center gap-3"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.15 }}
            >
                <OrgLogo />
                <div className="flex flex-col">
                    <h1 className="font-serif font-semibold tracking-[-0.02em] text-[14px] text-[color:var(--ink)]">
                        {greeting}, {userName}
                    </h1>
                    <span className="text-[12px] text-[color:var(--ink-muted)]">
                        {formattedDate}
                    </span>
                </div>
            </motion.div>

            {/* Actions */}
            <motion.div
                className="flex items-center gap-1.5"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.21 }}
            >
                <SearchTrigger />
                {actions}
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-[color:var(--ink)] hover:bg-[var(--surface-subtle)] relative"
                    title="Chat"
                    onClick={toggleChat}
                >
                    <MessageCircle className="h-5 w-5" />
                    {/* Unread indicator dot — static for now */}
                    <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--primary)] ring-2 ring-[var(--paper-bg)]" />
                </Button>
                <NotificationBell />
            </motion.div>
        </header>
    );
}
