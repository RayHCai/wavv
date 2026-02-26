import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { ApprovalRole, ApprovalStatus } from '@prisma/client';

export interface ApprovalChainEntry {
    role: 'PREPARER' | 'REVIEWER';
    customFieldId: string;
    reviewerOrder: number | null; // null for PREPARER
    user: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        email: string;
        clerkId: string;
    } | null;
}

/**
 * Fetch the sorted list of REVIEWER custom fields for a project (by reviewerOrder ASC).
 * Only includes fields that have a non-empty value on the given task.
 */
async function getFilledReviewerFields(taskId: string, projectId: string) {
    const reviewerFields = await prisma.customField.findMany({
        where: {
            projectId,
            dataType: 'USER',
            approvalRole: ApprovalRole.REVIEWER,
        },
        include: {
            customFieldValues: { where: { taskId } },
        },
        orderBy: { reviewerOrder: 'asc' },
    });

    return reviewerFields.filter((f) => f.customFieldValues[0]?.value?.trim());
}

export class ApprovalService {
    /**
     * Compute the ordered approval chain for a specific task.
     * Reads the project's USER custom fields with approvalRole != NONE,
     * ordered as: PREPARER (if set) → REVIEWER fields sorted by reviewerOrder.
     * For each entry, resolves the user from the task's custom field value.
     */
    static async computeApprovalChain(
        taskId: string,
    ): Promise<ApprovalChainEntry[]> {
        const task = await prisma.task.findUnique({
            where: { id: taskId },
            select: { projectId: true },
        });
        if (!task) return [];

        const chain: ApprovalChainEntry[] = [];

        // 1. PREPARER entry (at most one per project)
        const preparerField = await prisma.customField.findFirst({
            where: {
                projectId: task.projectId,
                dataType: 'USER',
                approvalRole: ApprovalRole.PREPARER,
            },
        });
        if (preparerField) {
            const cfv = await prisma.customFieldValue.findUnique({
                where: {
                    customFieldId_taskId: {
                        customFieldId: preparerField.id,
                        taskId,
                    },
                },
            });
            let user: ApprovalChainEntry['user'] = null;
            if (cfv?.value?.trim()) {
                user =
                    (await prisma.user.findUnique({
                        where: { id: cfv.value },
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                            email: true,
                            clerkId: true,
                        },
                    })) ?? null;
            }
            chain.push({
                role: 'PREPARER',
                customFieldId: preparerField.id,
                reviewerOrder: null,
                user,
            });
        }

        // 2. REVIEWER entries sorted by reviewerOrder ASC
        const reviewerFields = await prisma.customField.findMany({
            where: {
                projectId: task.projectId,
                dataType: 'USER',
                approvalRole: ApprovalRole.REVIEWER,
            },
            orderBy: { reviewerOrder: 'asc' },
        });
        for (const field of reviewerFields) {
            const cfv = await prisma.customFieldValue.findUnique({
                where: {
                    customFieldId_taskId: { customFieldId: field.id, taskId },
                },
            });
            let user: ApprovalChainEntry['user'] = null;
            if (cfv?.value?.trim()) {
                user =
                    (await prisma.user.findUnique({
                        where: { id: cfv.value },
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                            email: true,
                            clerkId: true,
                        },
                    })) ?? null;
            }
            chain.push({
                role: 'REVIEWER',
                customFieldId: field.id,
                reviewerOrder: field.reviewerOrder,
                user,
            });
        }

        return chain;
    }

    /**
     * Get the approval workflow steps for a project (ordered by step).
     * @deprecated Project-level workflow replaced by per-task column-driven approval.
     */
    static async getWorkflow(projectId: string) {
        return prisma.approvalWorkflowStep.findMany({
            where: { projectId },
            include: {
                user: {
                    select: {
                        id: true,
                        firstName: true,
                        lastName: true,
                        email: true,
                        clerkId: true,
                    },
                },
            },
            orderBy: { order: 'asc' },
        });
    }

    /**
     * Replace all approval workflow steps for a project.
     * @deprecated Project-level workflow replaced by per-task column-driven approval.
     */
    static async setWorkflow(
        projectId: string,
        steps: Array<{ userId: string }>,
    ) {
        return prisma.$transaction(async (tx) => {
            await tx.approvalWorkflowStep.deleteMany({ where: { projectId } });
            if (steps.length > 0) {
                await tx.approvalWorkflowStep.createMany({
                    data: steps.map((s, i) => ({
                        projectId,
                        userId: s.userId,
                        order: i,
                    })),
                });
            }
            return tx.approvalWorkflowStep.findMany({
                where: { projectId },
                include: {
                    user: {
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                            email: true,
                            clerkId: true,
                        },
                    },
                },
                orderBy: { order: 'asc' },
            });
        });
    }

    /**
     * Submit/advance a task through the approval workflow.
     *
     * totalSteps = number of REVIEWER fields that have a non-empty value on this task,
     *              sorted by reviewerOrder. (0..N, unlimited)
     *
     * currentReviewerIndex:
     *   0 → IN_PREPARATION (any member can submit)
     *   1 → reviewer at sorted position 0 is active
     *   2 → reviewer at sorted position 1 is active
     *   ...
     *   N+1 → COMPLETED
     */
    static async submitTask(taskId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus === ApprovalStatus.COMPLETED) {
            throw new Error('Task is already completed');
        }

        // Count filled reviewer slots for this specific task
        const filledReviewers = await getFilledReviewerFields(
            taskId,
            task.projectId,
        );
        const totalSteps = filledReviewers.length;

        const newIndex = task.currentReviewerIndex + 1;
        const newStatus =
            newIndex > totalSteps
                ? ApprovalStatus.COMPLETED
                : ApprovalStatus.IN_REVIEW;

        const updated = await prisma.task.update({
            where: { id: taskId },
            data: {
                currentReviewerIndex: newIndex,
                approvalStatus: newStatus,
                isLocked: true,
            },
            include: ApprovalService.taskInclude,
        });

        const approvalChain =
            await ApprovalService.computeApprovalChain(taskId);

        logger.info('Task submitted for approval', {
            taskId,
            newIndex,
            newStatus,
            totalSteps,
        });

        return { ...updated, approvalChain };
    }

    /**
     * Reject/return a task to the previous reviewer level.
     */
    static async rejectTask(taskId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus === ApprovalStatus.IN_PREPARATION) {
            throw new Error('Cannot reject a task that is in preparation');
        }

        const newIndex = Math.max(0, task.currentReviewerIndex - 1);
        const newStatus =
            newIndex === 0
                ? ApprovalStatus.IN_PREPARATION
                : ApprovalStatus.IN_REVIEW;

        const updated = await prisma.task.update({
            where: { id: taskId },
            data: {
                currentReviewerIndex: newIndex,
                approvalStatus: newStatus,
                isLocked: false,
            },
            include: ApprovalService.taskInclude,
        });

        const approvalChain =
            await ApprovalService.computeApprovalChain(taskId);

        logger.info('Task rejected', { taskId, newIndex, newStatus });

        return { ...updated, approvalChain };
    }

    /**
     * Reopen a completed task (project owners only). Resets to IN_PREPARATION.
     */
    static async reopenTask(taskId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus !== ApprovalStatus.COMPLETED) {
            throw new Error('Can only reopen completed tasks');
        }

        const updated = await prisma.task.update({
            where: { id: taskId },
            data: {
                currentReviewerIndex: 0,
                approvalStatus: ApprovalStatus.IN_PREPARATION,
                isLocked: false,
            },
            include: ApprovalService.taskInclude,
        });

        const approvalChain =
            await ApprovalService.computeApprovalChain(taskId);

        logger.info('Task reopened', { taskId });

        return { ...updated, approvalChain };
    }

    /**
     * Get the reviewer user at the task's current review level.
     * Returns null when index is 0 (IN_PREPARATION).
     *
     * currentReviewerIndex N means the reviewer at sorted position N-1 (0-indexed).
     */
    static async getCurrentReviewer(taskId: string) {
        const task = await prisma.task.findUnique({
            where: { id: taskId },
            select: { currentReviewerIndex: true, projectId: true },
        });
        if (!task || task.currentReviewerIndex === 0) return null;

        // Get all REVIEWER fields for this project sorted by reviewerOrder
        const reviewerFields = await prisma.customField.findMany({
            where: {
                projectId: task.projectId,
                dataType: 'USER',
                approvalRole: ApprovalRole.REVIEWER,
            },
            orderBy: { reviewerOrder: 'asc' },
        });

        // The current reviewer is at position currentReviewerIndex - 1 in the sorted list
        const targetField = reviewerFields[task.currentReviewerIndex - 1];
        if (!targetField) return null;

        const cfv = await prisma.customFieldValue.findUnique({
            where: {
                customFieldId_taskId: { customFieldId: targetField.id, taskId },
            },
        });
        if (!cfv?.value?.trim()) return null;

        const user = await prisma.user.findUnique({
            where: { id: cfv.value },
            select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                clerkId: true,
            },
        });

        return user ? { userId: user.id, user } : null;
    }

    static readonly taskInclude = {
        project: {
            select: { id: true, description: true },
        },
        linkedFiles: {
            select: {
                id: true,
                filename: true,
                originalName: true,
                filesize: true,
                mimeType: true,
            },
        },
        customFieldValues: {
            include: {
                customField: {
                    select: {
                        id: true,
                        name: true,
                        dataType: true,
                        required: true,
                        approvalRole: true,
                        reviewerOrder: true,
                        customOptions: true,
                    },
                },
            },
        },
    } as const;
}
