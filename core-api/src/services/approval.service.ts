import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { ApprovalStatus } from '@prisma/client';

export class ApprovalService {
    /**
     * Get the approval workflow steps for a project (ordered by step)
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
     * Replace all approval workflow steps for a project with a new ordered list.
     * Pass an empty array to remove all steps (0-reviewer workflow).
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
     * - currentReviewerIndex 0 → IN_PREPARATION (any member can submit)
     * - currentReviewerIndex N (N > 0) → IN_REVIEW at step order N-1
     *
     * After submit:
     * - newIndex = currentReviewerIndex + 1
     * - newIndex > totalSteps → COMPLETED, isLocked = true
     * - newIndex <= totalSteps → IN_REVIEW at step order newIndex-1, isLocked = true
     */
    static async submitTask(taskId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus === ApprovalStatus.COMPLETED) {
            throw new Error('Task is already completed');
        }

        const totalSteps = await prisma.approvalWorkflowStep.count({
            where: { projectId: task.projectId },
        });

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

        logger.info('Task submitted for approval', {
            taskId,
            newIndex,
            newStatus,
        });

        return updated;
    }

    /**
     * Reject/return a task to the previous reviewer level.
     *
     * - Decrements currentReviewerIndex (min 0)
     * - If back to 0: IN_PREPARATION; else: IN_REVIEW
     * - Unlocks the task so the person it's returned to can edit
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

        logger.info('Task rejected', { taskId, newIndex, newStatus });

        return updated;
    }

    /**
     * Reopen a completed task (project owners only).
     * Resets to IN_PREPARATION at index 0, unlocked.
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

        logger.info('Task reopened', { taskId });

        return updated;
    }

    /**
     * Get the workflow step (and reviewer user) that corresponds to the task's
     * current review level. Returns null when the task is at IN_PREPARATION (index 0).
     */
    static async getCurrentReviewer(taskId: string) {
        const task = await prisma.task.findUnique({
            where: { id: taskId },
            select: { currentReviewerIndex: true, projectId: true },
        });

        if (!task || task.currentReviewerIndex === 0) return null;

        return prisma.approvalWorkflowStep.findUnique({
            where: {
                projectId_order: {
                    projectId: task.projectId,
                    order: task.currentReviewerIndex - 1,
                },
            },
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
        });
    }

    /**
     * Shared Prisma include block used by all approval mutations.
     * Mirrors TaskService's include but also pulls in project workflow steps
     * so the frontend can compute which actions are available.
     */
    static readonly taskInclude = {
        project: {
            select: {
                id: true,
                description: true,
                approvalWorkflowSteps: {
                    select: {
                        id: true,
                        order: true,
                        userId: true,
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
                    orderBy: { order: 'asc' as const },
                },
            },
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
                    },
                },
            },
        },
    } as const;
}
