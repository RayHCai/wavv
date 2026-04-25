'use client';

import {
    CheckCircle2,
    MoreVertical,
    Bell,
    Send,
    XCircle,
    RefreshCw,
    Link2,
    Activity,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import type { Task, ApprovalStatus } from '@/lib/api';

export interface TaskRowActionsMenuProps {
    task: Task;
    effectiveStatus: ApprovalStatus | undefined;
    currentUserId: string | undefined;
    readOnly: boolean;
    isProjectOwner: boolean;
    onTaskClick: (task: Task) => void;
    onSubmitTask: (task: Task) => void;
    onRejectTask: (task: Task) => void;
    onReopenTask: (task: Task) => void;
    onShareTaskLink: (task: Task) => void;
    /** Optional: className for the trigger button */
    triggerClassName?: string;
    /** Whether to show the Notify menu item (flat list shows it, grouped doesn't) */
    showNotify?: boolean;
}

export function TaskRowActionsMenu({
    task,
    effectiveStatus,
    currentUserId,
    readOnly,
    isProjectOwner,
    onTaskClick,
    onSubmitTask,
    onRejectTask,
    onReopenTask,
    onShareTaskLink,
    triggerClassName = 'h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity text-[#a1a1aa] hover:text-[#1a1a2e]',
    showNotify = false,
}: TaskRowActionsMenuProps) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className={triggerClassName}
                    onClick={(e) => e.stopPropagation()}
                >
                    <MoreVertical className="h-4 w-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {showNotify && (
                    <DropdownMenuItem
                        onClick={(e) => {
                            e.stopPropagation();
                            // Placeholder for future notification feature
                            import('sonner').then(({ toast }) => {
                                toast.info('Task notifications coming soon');
                            });
                        }}
                    >
                        <Bell className="h-4 w-4 mr-2" />
                        Notify
                    </DropdownMenuItem>
                )}
                {!readOnly &&
                    (() => {
                        const effStatus = effectiveStatus;
                        const chain = task.approvalChain ?? [];
                        const reviewers = chain
                            .filter((e) => e.role === 'REVIEWER')
                            .sort(
                                (a, b) =>
                                    (a.stepOrder ?? 0) - (b.stepOrder ?? 0),
                            );
                        const preparerEntry = chain.find(
                            (e) => e.role === 'PREPARER',
                        );
                        const activeReviewer =
                            effStatus === 'IN_REVIEW' &&
                            task.currentStepIndex > 0
                                ? reviewers[task.currentStepIndex - 1]
                                : null;
                        const isPreparer =
                            !!preparerEntry?.user &&
                            preparerEntry.user.id === currentUserId;
                        const isActiveReviewer =
                            !!activeReviewer?.user &&
                            activeReviewer.user.id === currentUserId;
                        const isLastStep =
                            task.currentStepIndex >= reviewers.length &&
                            reviewers.length > 0;

                        const canSubmitRow =
                            effStatus === 'IN_PREPARATION' && isPreparer;
                        const canForwardRow = isActiveReviewer && !isLastStep;
                        const canApproveRow = isActiveReviewer && isLastStep;
                        const canRejectRow = isActiveReviewer;
                        const isFinalReviewer =
                            reviewers.length > 0 &&
                            !!reviewers[reviewers.length - 1]?.user &&
                            reviewers[reviewers.length - 1].user!.id ===
                                currentUserId;
                        const canReopenRow =
                            effStatus === 'COMPLETED' &&
                            (isProjectOwner || isFinalReviewer);

                        return (
                            <>
                                {canSubmitRow && (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onSubmitTask(task);
                                            }}
                                        >
                                            <Send className="h-4 w-4 mr-2" />
                                            Submit for Review
                                        </DropdownMenuItem>
                                    </>
                                )}
                                {canForwardRow && (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onSubmitTask(task);
                                            }}
                                        >
                                            <Send className="h-4 w-4 mr-2" />
                                            Forward
                                        </DropdownMenuItem>
                                    </>
                                )}
                                {canApproveRow && (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onSubmitTask(task);
                                            }}
                                            className="text-green-600 focus:text-green-600"
                                        >
                                            <CheckCircle2 className="h-4 w-4 mr-2" />
                                            Approve
                                        </DropdownMenuItem>
                                    </>
                                )}
                                {canRejectRow && (
                                    <DropdownMenuItem
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onRejectTask(task);
                                        }}
                                        className="text-red-600 focus:text-red-600"
                                    >
                                        <XCircle className="h-4 w-4 mr-2" />
                                        Reject
                                    </DropdownMenuItem>
                                )}
                                {canReopenRow && (
                                    <DropdownMenuItem
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onReopenTask(task);
                                        }}
                                    >
                                        <RefreshCw className="h-4 w-4 mr-2" />
                                        Reopen Task
                                    </DropdownMenuItem>
                                )}
                                {(canSubmitRow ||
                                    canForwardRow ||
                                    canApproveRow ||
                                    canRejectRow ||
                                    canReopenRow) && <DropdownMenuSeparator />}
                            </>
                        );
                    })()}
                <DropdownMenuItem
                    onClick={(e) => {
                        e.stopPropagation();
                        onTaskClick(task);
                    }}
                >
                    <Activity className="h-4 w-4 mr-2" />
                    Activity
                </DropdownMenuItem>
                <DropdownMenuItem
                    onClick={(e) => {
                        e.stopPropagation();
                        onShareTaskLink(task);
                    }}
                >
                    <Link2 className="h-4 w-4 mr-2" />
                    Share Link
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
