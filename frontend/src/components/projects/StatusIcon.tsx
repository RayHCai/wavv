'use client';

import { cn } from '@/lib/utils';
import type { ApprovalStatus } from '@/lib/api';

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
                    <circle cx="7" cy="7" r="6" fill="#3b9b72" />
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
                        stroke="#b5880a"
                        strokeWidth="1.2"
                    />
                    <path
                        d="M7 1.5A5.5 5.5 0 0 1 12.5 7H7V1.5Z"
                        fill="#b5880a"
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
                        stroke="#94a3b8"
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

export function getStatusColor(status: ApprovalStatus): string {
    switch (status) {
        case 'COMPLETED':
            return '#3b9b72';
        case 'IN_REVIEW':
            return '#b5880a';
        case 'IN_PREPARATION':
        default:
            return '#94a3b8';
    }
}

export const STATUS_ORDER: ApprovalStatus[] = [
    'IN_REVIEW',
    'IN_PREPARATION',
    'COMPLETED',
];
