'use client';

import {
    Lock,
    Send,
    CheckCircle2,
    XCircle,
    RefreshCw,
    UserCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

// ─── Props ─────────────────────────────────────────────────────────────────────
export interface TaskApprovalPanelProps {
    effectiveApprovalStatus: string;
    isCurrentUserActiveReviewer: boolean;
    canSubmit: boolean;
    canForward: boolean;
    canApprove: boolean;
    canReject: boolean;
    canReopen: boolean;
    hasUnresolvedComments: boolean;
    openCommentsCount: number;
    isApprovalLoading: boolean;
    onSubmitTask: () => void;
    onRejectTask: () => void;
    onReopenTask: () => void;
}

// ─── TaskApprovalPanel ─────────────────────────────────────────────────────────
// Renders the approval action strip: locked banners, submit/forward/approve/reject/reopen buttons.
export function TaskApprovalPanel({
    effectiveApprovalStatus,
    isCurrentUserActiveReviewer,
    canSubmit,
    canForward,
    canApprove,
    canReject,
    canReopen,
    hasUnresolvedComments,
    openCommentsCount,
    isApprovalLoading,
    onSubmitTask,
    onRejectTask,
    onReopenTask,
}: TaskApprovalPanelProps) {
    return (
        <div className="px-8 pb-3">
            {/* Locked banner for preparer / non-reviewer when task is IN_REVIEW */}
            {effectiveApprovalStatus === 'IN_REVIEW' &&
                !isCurrentUserActiveReviewer && (
                    <div className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                        <Lock className="h-4 w-4 text-amber-600 shrink-0" />
                        <div className="flex-1">
                            <span className="text-[13px] font-medium text-amber-700">
                                Locked — Under Review
                            </span>
                            <p className="text-[12px] text-amber-600 mt-0.5">
                                This task has been submitted and is awaiting
                                reviewer approval.
                            </p>
                        </div>
                    </div>
                )}

            {/* Locked banner for completed task */}
            {effectiveApprovalStatus === 'COMPLETED' && !canReopen && (
                <div className="flex items-center gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
                    <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                    <div className="flex-1">
                        <span className="text-[13px] font-medium text-green-700">
                            Complete
                        </span>
                        <p className="text-[12px] text-green-600 mt-0.5">
                            This task has been approved and completed.
                        </p>
                    </div>
                </div>
            )}

            {/* Submit button for preparer */}
            {canSubmit && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-4 py-3">
                    <Send className="h-4 w-4 text-[var(--accent-500)] shrink-0" />
                    <span className="text-[13px] text-[#52525b] flex-1 whitespace-nowrap">
                        Ready to submit this task for review?
                    </span>
                    <Button
                        size="sm"
                        className="cursor-pointer bg-[var(--accent-500)] hover:bg-[#4a6f8a] text-white h-8 text-[12px]"
                        onClick={onSubmitTask}
                        disabled={isApprovalLoading}
                    >
                        <Send className="h-3 w-3 mr-1.5" />
                        Submit for Review
                    </Button>
                </div>
            )}

            {/* Reviewer action bar */}
            {(canForward || canApprove || canReject) && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                    <UserCheck className="h-4 w-4 text-amber-600 shrink-0" />
                    <span className="text-[13px] text-amber-700 font-medium flex-1 whitespace-nowrap">
                        This task is awaiting your review
                    </span>
                    <div className="flex items-center gap-2">
                        {canReject && (
                            <Button
                                size="sm"
                                variant="outline"
                                className="cursor-pointer border-red-200 text-red-600 hover:bg-red-50 h-8 text-[12px]"
                                onClick={onRejectTask}
                                disabled={isApprovalLoading}
                            >
                                <XCircle className="h-3 w-3 mr-1.5" />
                                Reject
                            </Button>
                        )}
                        {canForward && (
                            <Button
                                size="sm"
                                className="cursor-pointer bg-[var(--accent-500)] hover:bg-[#4a6f8a] text-white h-8 text-[12px]"
                                onClick={onSubmitTask}
                                disabled={isApprovalLoading}
                            >
                                <Send className="h-3 w-3 mr-1.5" />
                                Forward
                            </Button>
                        )}
                        {canApprove && (
                            <Button
                                size="sm"
                                className="cursor-pointer bg-green-600 hover:bg-green-700 text-white h-8 text-[12px] disabled:opacity-50"
                                onClick={onSubmitTask}
                                disabled={
                                    isApprovalLoading || hasUnresolvedComments
                                }
                                title={
                                    hasUnresolvedComments
                                        ? `Resolve all ${openCommentsCount} comment thread${openCommentsCount > 1 ? 's' : ''} before approving`
                                        : undefined
                                }
                            >
                                <CheckCircle2 className="h-3 w-3 mr-1.5" />
                                Approve
                            </Button>
                        )}
                    </div>
                </div>
            )}

            {/* Reopen action for completed task */}
            {canReopen && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
                    <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                    <span className="text-[13px] text-green-700 font-medium flex-1 whitespace-nowrap">
                        This task has been approved and completed.
                    </span>
                    <Button
                        size="sm"
                        variant="outline"
                        className="cursor-pointer h-8 text-[12px]"
                        onClick={onReopenTask}
                        disabled={isApprovalLoading}
                    >
                        <RefreshCw className="h-3 w-3 mr-1.5" />
                        Reopen
                    </Button>
                </div>
            )}

            {/* Unresolved comments warning */}
            {hasUnresolvedComments && (
                <div className="flex items-center gap-2 mt-2 text-[12px] text-amber-600">
                    <XCircle className="h-3.5 w-3.5" />
                    <span>
                        {openCommentsCount} unresolved comment thread
                        {openCommentsCount > 1 ? 's' : ''} must be resolved
                        before approval
                    </span>
                </div>
            )}
        </div>
    );
}
