'use client';

import { cn } from '@/lib/utils';
import type { Task, CustomField } from '@/lib/api';
import { StatusIcon } from './StatusIcon';
import { PriorityIcon } from './PriorityIcon';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';

interface LinearIssueRowProps {
    task: Task;
    projectPrefix?: string;
    customFields?: CustomField[];
    onClick: () => void;
    isSelected?: boolean;
    className?: string;
}

/**
 * A single task row styled like Linear's issue rows (light/white theme).
 * Compact single-line: priority | ID | status | title | labels | assignee | date
 */
export function LinearIssueRow({
    task,
    projectPrefix = 'WAV',
    onClick,
    isSelected,
    className,
}: LinearIssueRowProps) {
    const taskId = task.taskNumber
        ? `${projectPrefix}-${task.taskNumber}`
        : null;

    const assignee = (task.approvalChain ?? []).find(
        (e) => e.role === 'PREPARER' && e.user,
    )?.user;

    const assigneeInitial =
        assignee?.firstName?.[0]?.toUpperCase() ||
        assignee?.email?.[0]?.toUpperCase() ||
        null;

    const dueDate = task.dueAt ? formatRelativeDate(task.dueAt) : null;
    const isOverdue =
        task.dueAt &&
        new Date(task.dueAt) < new Date() &&
        task.approvalStatus !== 'COMPLETED';

    return (
        <div
            onClick={onClick}
            className={cn(
                'flex items-center h-[36px] px-4 gap-2.5 cursor-pointer',
                'text-[13px] transition-colors duration-75',
                'hover:bg-[#f8f9fb] border-b border-transparent',
                isSelected && 'bg-[#f0f2f5]',
                className,
            )}
        >
            {/* Priority icon */}
            <div className="w-5 flex items-center justify-center shrink-0">
                <PriorityIcon priority="none" size={14} />
            </div>

            {/* Task ID */}
            {taskId && (
                <span className="text-[12px] text-[#8c969e] font-mono w-[60px] shrink-0 tabular-nums">
                    {taskId}
                </span>
            )}

            {/* Status icon */}
            <div className="w-4 flex items-center justify-center shrink-0">
                <StatusIcon status={task.approvalStatus} size={14} />
            </div>

            {/* Title */}
            <span className="flex-1 truncate text-[#2e3b44] min-w-0 font-[450]">
                {task.name}
            </span>

            {/* Section label */}
            {task.section?.name && (
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#f1f5f9] text-[#64748b] shrink-0 max-w-[100px] truncate">
                    {task.section.name}
                </span>
            )}

            {/* Due date */}
            {dueDate && (
                <span
                    className={cn(
                        'text-[12px] shrink-0 tabular-nums',
                        isOverdue ? 'text-[#e05252]' : 'text-[#8c969e]',
                    )}
                >
                    {dueDate}
                </span>
            )}

            {/* Assignee avatar */}
            <div className="w-5 flex items-center justify-center shrink-0">
                {assigneeInitial ? (
                    <Avatar className="h-5 w-5">
                        <AvatarFallback className="text-[9px] bg-[#e2e8f0] text-[#64748b]">
                            {assigneeInitial}
                        </AvatarFallback>
                    </Avatar>
                ) : (
                    <div className="h-5 w-5 rounded-full border border-dashed border-[#cbd5e1]" />
                )}
            </div>
        </div>
    );
}

interface LinearIssueGroupHeaderProps {
    status: Task['approvalStatus'];
    label: string;
    count: number;
    isCollapsed?: boolean;
    onToggle?: () => void;
}

export function LinearIssueGroupHeader({
    status,
    label,
    count,
    isCollapsed,
    onToggle,
}: LinearIssueGroupHeaderProps) {
    return (
        <button
            onClick={onToggle}
            className="flex items-center gap-2 w-full h-8 px-4 text-[13px] font-medium text-[#2e3b44] hover:bg-[#f8f9fb] transition-colors cursor-pointer"
        >
            <svg
                width="12"
                height="12"
                viewBox="0 0 12 12"
                className={cn(
                    'shrink-0 text-[#94a3b8] transition-transform duration-150',
                    isCollapsed ? '' : 'rotate-90',
                )}
            >
                <path
                    d="M4.5 2.5L8 6L4.5 9.5"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                />
            </svg>
            <StatusIcon status={status} size={14} />
            <span>{label}</span>
            <span className="text-[#8c969e] text-[12px] font-normal">
                {count}
            </span>
        </button>
    );
}

function formatRelativeDate(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = date.getTime() - now.getTime();
    const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Tomorrow';
    if (diffDays === -1) return 'Yesterday';
    if (diffDays > 0 && diffDays <= 7) return `${diffDays}d`;
    if (diffDays < 0 && diffDays >= -7) return `${Math.abs(diffDays)}d ago`;

    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
