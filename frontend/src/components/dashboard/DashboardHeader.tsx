'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { SearchTrigger } from '@/components/search/UniversalSearch';
import { useTenantBranding } from '@/contexts/TenantBrandingContext';
import { EASING } from '@/lib/animation';

interface DashboardHeaderProps {
    userName?: string;
    className?: string;
    /** Extra buttons rendered between the search trigger and the notification bell */
    actions?: React.ReactNode;
}

function OrgLogo() {
    const { logoUrl, organizationName } = useTenantBranding();

    if (!logoUrl) return null;

    return (
        <img
            src={logoUrl}
            alt={organizationName}
            className="h-10 w-10 rounded-lg object-cover"
        />
    );
}

export function DashboardHeader({ className, actions }: DashboardHeaderProps) {
    return (
        <header
            className={cn(
                'sticky top-0 z-20 flex items-center justify-between',
                'px-3 py-2 md:px-5',
                'bg-background',
                'border-b border-gray-200',
                className,
            )}
        >
            {/* Org logo */}
            <motion.div
                className="flex items-center gap-3"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: EASING, delay: 0.05 }}
            >
                <OrgLogo />
            </motion.div>

            {/* Actions */}
            <motion.div
                className="flex items-center gap-1.5"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: EASING, delay: 0.08 }}
            >
                <SearchTrigger />
                {actions}
                <NotificationBell />
            </motion.div>
        </header>
    );
}
