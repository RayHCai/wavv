import React from 'react';
import { CheckCircle2, Circle, Clock } from 'lucide-react';
import type { ApprovalStatus } from '@/lib/api';

/** Icon + color config for approval statuses used across dashboard cards and task lists. */
export const APPROVAL_STATUS_CONFIG: Record<
    ApprovalStatus,
    { icon: React.ReactNode; color: string }
> = {
    COMPLETED: {
        icon: <CheckCircle2 className="w-3 h-3" />,
        color: 'text-[var(--status-complete)]',
    },
    IN_REVIEW: {
        icon: <Clock className="w-3 h-3" />,
        color: 'text-[var(--status-review)]',
    },
    IN_PREPARATION: {
        icon: <Circle className="w-3 h-3" />,
        color: 'text-gray-500',
    },
};

/** Fallback when the status key is missing or unrecognised. */
export const DEFAULT_STATUS_CONFIG = {
    icon: <Circle className="w-3 h-3" />,
    color: 'text-gray-500',
};

/** Safely look up a status config, falling back to the default. */
export function getApprovalStatusConfig(status: string) {
    return (
        (
            APPROVAL_STATUS_CONFIG as Record<
                string,
                (typeof APPROVAL_STATUS_CONFIG)[ApprovalStatus]
            >
        )[status] ?? DEFAULT_STATUS_CONFIG
    );
}
