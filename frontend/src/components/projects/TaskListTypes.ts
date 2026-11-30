import type { DataType, Task } from '@/lib/api';
import { User as UserIcon, CheckCircle2, Calendar } from 'lucide-react';
import { ordinal } from '@/lib/dateUtils';

export const STATUS_COL_WIDTH = 160;

export function formatApprovalStatus(task: Task): string {
    if (task.approvalStatus === 'COMPLETED') return 'Complete';
    if (task.approvalStatus === 'IN_REVIEW') {
        const totalSteps = (task.approvalChain ?? []).filter(
            (e) => e.role === 'REVIEWER',
        ).length;
        if (totalSteps <= 1) return 'Under Review';
        const level = task.currentStepIndex;
        return `${level}${ordinal(level)} Level Review`;
    }
    if (task.approvalStatus === 'IN_PREPARATION') return 'In Preparation';
    return task.approvalStatus ?? '—';
}

// Field types shown in the "New field" dropdown (Text is the default, not shown)
export const FIELD_TYPES = [
    {
        value: 'USER' as DataType,
        label: 'Person',
        icon: UserIcon,
    },
    {
        value: 'CUSTOM' as DataType,
        label: 'Status',
        icon: CheckCircle2,
    },
    {
        value: 'DATE' as DataType,
        label: 'Date',
        icon: Calendar,
    },
] as const;
