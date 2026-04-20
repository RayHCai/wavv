'use client';

import { cn } from '@/lib/utils';
import { colors } from '@/lib/colors';
import type { ApprovalStatus } from '@/lib/api';

const APPROVAL_COLORS: Record<ApprovalStatus, string> = {
    COMPLETED: colors.status.complete,
    IN_REVIEW: colors.status.review,
    IN_PREPARATION: colors.steel[400],
};

/**
 * Linear-style status icons rendered as SVG circles (light theme).
 * - IN_PREPARATION (Todo): Gray dashed circle
 * - IN_REVIEW: Half-filled amber circle
 * - COMPLETED: Filled green circle with checkmark
 */

interface StatusIconProps {
    status: ApprovalStatus;
    className?: string;
    size?: number;
}

export function StatusIcon({ status, className, size = 14 }: StatusIconProps) {
    switch (status) {
        case 'COMPLETED':
            return (
                <svg
                    width={size}
                    height={size}
                    viewBox="0 0 14 14"
                    fill="none"
                    className={cn('shrink-0', className)}
                >
                    <circle
                        cx="7"
                        cy="7"
                        r="6"
                        fill={APPROVAL_COLORS.COMPLETED}
                    />
                    <path
                        d="M4.5 7.2L6.2 8.9L9.5 5.5"
                        stroke="#ffffff"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            );

        case 'IN_REVIEW':
            return (
                <svg
                    width={size}
                    height={size}
                    viewBox="0 0 14 14"
                    fill="none"
                    className={cn('shrink-0', className)}
                >
                    <circle
                        cx="7"
                        cy="7"
                        r="5.5"
                        stroke={APPROVAL_COLORS.IN_REVIEW}
                        strokeWidth="1.2"
                    />
                    <path
                        d="M7 1.5A5.5 5.5 0 0 1 12.5 7H7V1.5Z"
                        fill={APPROVAL_COLORS.IN_REVIEW}
                    />
                </svg>
            );

        case 'IN_PREPARATION':
        default:
            return (
                <svg
                    width={size}
                    height={size}
                    viewBox="0 0 14 14"
                    fill="none"
                    className={cn('shrink-0', className)}
                >
                    <circle
                        cx="7"
                        cy="7"
                        r="5.5"
                        stroke={APPROVAL_COLORS.IN_PREPARATION}
                        strokeWidth="1.2"
                        strokeDasharray="2.5 2.5"
                    />
                </svg>
            );
    }
}

export function getStatusLabel(status: ApprovalStatus): string {
    switch (status) {
        case 'COMPLETED':
            return 'Done';
        case 'IN_REVIEW':
            return 'In Review';
        case 'IN_PREPARATION':
        default:
            return 'Todo';
    }
}
