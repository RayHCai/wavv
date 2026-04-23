'use client';

import { cn } from '@/lib/utils';

/**
 * Linear-style priority icons (light theme).
 * Bar chart icons with varying fill levels.
 */

export type PriorityLevel = 'urgent' | 'high' | 'medium' | 'low' | 'none';

interface PriorityIconProps {
    priority?: PriorityLevel | number;
    className?: string;
    size?: number;
}

function normalizePriority(priority?: PriorityLevel | number): PriorityLevel {
    if (typeof priority === 'string') return priority;
    if (typeof priority === 'number') {
        if (priority >= 4) return 'urgent';
        if (priority === 3) return 'high';
        if (priority === 2) return 'medium';
        if (priority === 1) return 'low';
        return 'none';
    }
    return 'none';
}

const PRIORITY_COLORS: Record<PriorityLevel, string> = {
    urgent: '#e05252',
    high: '#b5880a',
    medium: 'var(--accent-500)',
    low: '#94a3b8',
    none: '#cbd5e1',
};

const PRIORITY_LABELS: Record<PriorityLevel, string> = {
    urgent: 'Urgent',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
    none: 'No priority',
};

export function getPriorityLabel(priority?: PriorityLevel | number): string {
    return PRIORITY_LABELS[normalizePriority(priority)];
}

export function getPriorityColor(priority?: PriorityLevel | number): string {
    return PRIORITY_COLORS[normalizePriority(priority)];
}

export function PriorityIcon({
    priority,
    className,
    size = 16,
}: PriorityIconProps) {
    const level = normalizePriority(priority);
    const color = PRIORITY_COLORS[level];

    if (level === 'urgent') {
        return (
            <svg
                width={size}
                height={size}
                viewBox="0 0 14 14"
                fill="none"
                className={cn('shrink-0', className)}
            >
                <path
                    d="M6.13 2.26a1 1 0 0 1 1.74 0l4.5 7.88A1 1 0 0 1 11.5 11.5h-9a1 1 0 0 1-.87-1.36l4.5-7.88Z"
                    fill={color}
                />
                <path
                    d="M7 5.5v2"
                    stroke="#ffffff"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                />
                <circle cx="7" cy="9.2" r="0.6" fill="#ffffff" />
            </svg>
        );
    }

    const barsToFill =
        level === 'high' ? 3 : level === 'medium' ? 2 : level === 'low' ? 1 : 0;

    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 14 14"
            fill="none"
            className={cn('shrink-0', className)}
        >
            <rect
                x="2"
                y="9"
                width="2"
                height="3"
                rx="0.5"
                fill={barsToFill >= 1 ? color : '#e2e8f0'}
            />
            <rect
                x="5"
                y="7"
                width="2"
                height="5"
                rx="0.5"
                fill={barsToFill >= 2 ? color : '#e2e8f0'}
            />
            <rect
                x="8"
                y="4.5"
                width="2"
                height="7.5"
                rx="0.5"
                fill={barsToFill >= 3 ? color : '#e2e8f0'}
            />
            <rect
                x="11"
                y="2"
                width="2"
                height="10"
                rx="0.5"
                fill={barsToFill >= 4 ? color : '#e2e8f0'}
            />
        </svg>
    );
}
