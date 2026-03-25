import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import {
    ApprovalStatus,
    ApprovalActionType,
    WorkflowStepType,
} from '@prisma/client';
import { ActionService } from './action.service';
import { ActorContext } from '@/types';

export interface ApprovalChainEntry {
    role: 'PREPARER' | 'REVIEWER';
    customFieldId: string;
    stepOrder: number;
    user: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        email: string;
        clerkId: string;
    } | null;
}

/**
 * Fetch the sorted list of REVIEWER workflow steps for a project.
 * For each step, resolve the user from the task's custom field value.
 */
async function getFilledReviewerSteps(taskId: string, projectId: string) {
    const steps = await prisma.approvalWorkflowStep.findMany({
        where: {
            projectId,
            type: WorkflowStepType.REVIEWER,
        },
        include: {
            customField: {
                include: {
                    customFieldValues: { where: { taskId } },
                },
            },
        },
        orderBy: { order: 'asc' },
    });

    return steps.filter((s) =>
        s.customField.customFieldValues[0]?.value?.trim(),
    );
}

export class ApprovalService {
    /**
     * Compute the ordered approval chain for a specific task.
     * Reads the project's ApprovalWorkflowSteps (PREPARER first, then REVIEWERs by order).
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
        const preparerStep = await prisma.approvalWorkflowStep.findFirst({
            where: {
                projectId: task.projectId,
                type: WorkflowStepType.PREPARER,
            },
            include: {
                customField: {
                    include: {
                        customFieldValues: { where: { taskId } },
                    },
                },
            },
        });

        if (preparerStep) {
            const cfValue =
                preparerStep.customField.customFieldValues[0]?.value?.trim();
            let user: ApprovalChainEntry['user'] = null;
            if (cfValue) {
                user =
                    (await prisma.user.findUnique({
                        where: { id: cfValue },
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
                customFieldId: preparerStep.customFieldId,
                stepOrder: preparerStep.order,
                user,
            });
        }

        // 2. REVIEWER entries sorted by order ASC
        const reviewerSteps = await prisma.approvalWorkflowStep.findMany({
            where: {
                projectId: task.projectId,
                type: WorkflowStepType.REVIEWER,
            },
            include: {
                customField: {
                    include: {
                        customFieldValues: { where: { taskId } },
                    },
                },
            },
            orderBy: { order: 'asc' },
        });

        for (const step of reviewerSteps) {
            const cfValue =
                step.customField.customFieldValues[0]?.value?.trim();
            let user: ApprovalChainEntry['user'] = null;
            if (cfValue) {
                user =
                    (await prisma.user.findUnique({
                        where: { id: cfValue },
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
                customFieldId: step.customFieldId,
                stepOrder: step.order,
                user,
            });
        }

        return chain;
    }

    /**
     * Get the approval workflow steps for a project
     */
    static async getWorkflow(projectId: string) {
        return prisma.approvalWorkflowStep.findMany({
            where: { projectId },
            include: {
                customField: {
                    select: {
                        id: true,
                        name: true,
                        dataType: true,
                    },
                },
            },
            orderBy: { order: 'asc' },
        });
    }

    /**
     * Replace all approval workflow steps for a project.
     */
    static async setWorkflow(
        projectId: string,
        steps: Array<{
            type: WorkflowStepType;
            customFieldId: string;
            order: number;
        }>,
        actor?: ActorContext,
    ) {
        return prisma.$transaction(async (tx) => {
            const previousSteps = await tx.approvalWorkflowStep.findMany({
                where: { projectId },
                select: { type: true, customFieldId: true, order: true },
                orderBy: { order: 'asc' },
            });

            await tx.approvalWorkflowStep.deleteMany({
                where: { projectId },
            });
            if (steps.length > 0) {
                await tx.approvalWorkflowStep.createMany({
                    data: steps.map((s) => ({
                        projectId,
                        type: s.type,
                        customFieldId: s.customFieldId,
                        order: s.order,
                    })),
                });
            }

            if (actor) {
                const project = await tx.project.findUnique({
                    where: { id: projectId },
                    select: { organizationId: true },
                });
                if (project) {
                    await ActionService.createAction(
                        {
                            type: 'UPDATED',
                            entityType: 'PROJECT',
                            entityId: projectId,
                            changes: {
                                approvalWorkflow: {
                                    from: previousSteps,
                                    to: steps,
                                },
                            },
                            userId: actor.userId,
                            organizationId: project.organizationId,
                        },
                        tx,
                    );
                }
            }

            return tx.approvalWorkflowStep.findMany({
                where: { projectId },
                include: {
                    customField: {
                        select: {
                            id: true,
                            name: true,
                            dataType: true,
                        },
                    },
                },
                orderBy: { order: 'asc' },
            });
        });
    }

    /**
     * Submit/advance a task through the approval workflow.
     */
    static async submitTask(taskId: string, actorId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus === ApprovalStatus.COMPLETED) {
            throw new Error('Task is already completed');
        }

        const filledReviewers = await getFilledReviewerSteps(
            taskId,
            task.projectId,
        );
        const totalSteps = filledReviewers.length;

        const newIndex = task.currentStepIndex + 1;
        const newStatus =
            newIndex > totalSteps
                ? ApprovalStatus.COMPLETED
                : ApprovalStatus.IN_REVIEW;

        const updated = await prisma.$transaction(async (tx) => {
            const updatedTask = await tx.task.update({
                where: { id: taskId },
                data: {
                    currentStepIndex: newIndex,
                    approvalStatus: newStatus,
                },
                include: ApprovalService.taskInclude,
            });

            await tx.approvalAction.create({
                data: {
                    taskId,
                    userId: actorId,
                    stepId: null,
                    action:
                        newStatus === ApprovalStatus.COMPLETED
                            ? ApprovalActionType.APPROVED
                            : ApprovalActionType.SUBMITTED,
                },
            });

            return updatedTask;
        });

        const approvalChain =
            await ApprovalService.computeApprovalChain(taskId);

        logger.info('Task submitted for approval', {
            taskId,
            newIndex,
            newStatus,
            totalSteps,
            actorId,
        });

        return { ...updated, approvalChain };
    }

    /**
     * Reject a task — resets to step 0 (IN_PREPARATION).
     */
    static async rejectTask(taskId: string, actorId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus === ApprovalStatus.IN_PREPARATION) {
            throw new Error('Cannot reject a task that is in preparation');
        }

        const updated = await prisma.$transaction(async (tx) => {
            const updatedTask = await tx.task.update({
                where: { id: taskId },
                data: {
                    currentStepIndex: 0,
                    approvalStatus: ApprovalStatus.IN_PREPARATION,
                },
                include: ApprovalService.taskInclude,
            });

            await tx.approvalAction.create({
                data: {
                    taskId,
                    userId: actorId,
                    stepId: null,
                    action: ApprovalActionType.REJECTED,
                },
            });

            return updatedTask;
        });

        const approvalChain =
            await ApprovalService.computeApprovalChain(taskId);

        logger.info('Task rejected', { taskId, actorId });

        return { ...updated, approvalChain };
    }

    /**
     * Reopen a completed task. Resets to IN_PREPARATION.
     */
    static async reopenTask(taskId: string, actorId: string) {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task) throw new Error('Task not found');
        if (task.approvalStatus !== ApprovalStatus.COMPLETED) {
            throw new Error('Can only reopen completed tasks');
        }

        const updated = await prisma.$transaction(async (tx) => {
            const updatedTask = await tx.task.update({
                where: { id: taskId },
                data: {
                    currentStepIndex: 0,
                    approvalStatus: ApprovalStatus.IN_PREPARATION,
                },
                include: ApprovalService.taskInclude,
            });

            await tx.approvalAction.create({
                data: {
                    taskId,
                    userId: actorId,
                    stepId: null,
                    action: ApprovalActionType.SUBMITTED,
                },
            });

            return updatedTask;
        });

        const approvalChain =
            await ApprovalService.computeApprovalChain(taskId);

        logger.info('Task reopened', { taskId, actorId });

        return { ...updated, approvalChain };
    }

    /**
     * Check if submitting this task would advance it to COMPLETED.
     */
    static async wouldSubmitComplete(taskId: string): Promise<boolean> {
        const task = await prisma.task.findUnique({ where: { id: taskId } });
        if (!task || task.approvalStatus === ApprovalStatus.COMPLETED)
            return false;

        const filledReviewers = await getFilledReviewerSteps(
            taskId,
            task.projectId,
        );
        return task.currentStepIndex + 1 > filledReviewers.length;
    }

    /**
     * Get the reviewer user at the task's current review level.
     */
    static async getCurrentReviewer(taskId: string) {
        const task = await prisma.task.findUnique({
            where: { id: taskId },
            select: { currentStepIndex: true, projectId: true },
        });
        if (!task || task.currentStepIndex === 0) return null;

        const reviewerSteps = await prisma.approvalWorkflowStep.findMany({
            where: {
                projectId: task.projectId,
                type: WorkflowStepType.REVIEWER,
            },
            include: {
                customField: {
                    include: {
                        customFieldValues: { where: { taskId } },
                    },
                },
            },
            orderBy: { order: 'asc' },
        });

        const targetStep = reviewerSteps[task.currentStepIndex - 1];
        if (!targetStep) return null;

        const cfValue =
            targetStep.customField.customFieldValues[0]?.value?.trim();
        if (!cfValue) return null;

        const user = await prisma.user.findUnique({
            where: { id: cfValue },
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

    /**
     * Get approval actions (audit trail) for a task
     */
    static async getApprovalActions(taskId: string) {
        return prisma.approvalAction.findMany({
            where: { taskId },
            include: {
                user: {
                    select: {
                        id: true,
                        firstName: true,
                        lastName: true,
                        email: true,
                    },
                },
            },
            orderBy: { createdAt: 'asc' },
        });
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
                        order: true,
                        customOptions: true,
                    },
                },
            },
        },
    } as const;
}
