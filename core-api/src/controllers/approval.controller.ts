import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ApprovalService } from '../services/approval.service';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { triggerNotification } from '../lib/knock';

export class ApprovalController {
    /**
     * Get the approval workflow steps for a project
     * GET /projects/:projectId/approval-workflow
     */
    static async getWorkflow(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const project = await ProjectService.getProjectById(projectId);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'You do not have access to this project',
                    403,
                    'FORBIDDEN',
                );
            }

            const steps = await ApprovalService.getWorkflow(projectId);
            return ResponseUtil.success(res, steps);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get approval workflow', {
                error: errorMessage,
                projectId,
            });
            return ResponseUtil.error(
                res,
                `Failed to get approval workflow: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Set (replace) the approval workflow steps for a project
     * PUT /projects/:projectId/approval-workflow
     *
     * Body: { steps: Array<{ userId: string }> }
     * Steps are ordered by their position in the array (index 0 = first reviewer).
     * Pass an empty array to configure a 0-reviewer workflow.
     */
    static async setWorkflow(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId } = req.params;
        const { steps } = req.body;

        if (!Array.isArray(steps)) {
            return ResponseUtil.error(
                res,
                'steps must be an array',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can configure the approval workflow',
                    403,
                    'FORBIDDEN',
                );
            }

            // Validate each step has a userId
            for (let i = 0; i < steps.length; i++) {
                const s = steps[i];
                if (!s.userId || typeof s.userId !== 'string') {
                    return ResponseUtil.error(
                        res,
                        `Step ${i}: userId is required and must be a string`,
                        400,
                        'VALIDATION_ERROR',
                    );
                }
            }

            const result = await ApprovalService.setWorkflow(
                projectId,
                steps as Array<{ userId: string }>,
            );
            return ResponseUtil.success(res, result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to set approval workflow', {
                error: errorMessage,
                projectId,
            });
            return ResponseUtil.error(
                res,
                `Failed to set approval workflow: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Submit/advance a task through the approval workflow
     * POST /projects/:projectId/tasks/:id/submit
     *
     * - At IN_PREPARATION (index 0): any project member/owner can submit
     * - At IN_REVIEW (index N): only the reviewer at step order N-1 can submit
     */
    static async submitTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const task = await TaskService.getTaskById(id);
            if (!task) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (task.approvalStatus === 'COMPLETED') {
                return ResponseUtil.error(
                    res,
                    'Task is already completed',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isMember = await ProjectService.isUserMember(
                projectId,
                user.id,
            );
            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );

            if (!isMember && !isOwner) {
                return ResponseUtil.error(
                    res,
                    'You do not have access to this project',
                    403,
                    'FORBIDDEN',
                );
            }

            // At review stage: only the specific reviewer can submit
            if (task.currentReviewerIndex > 0) {
                const currentReviewer =
                    await ApprovalService.getCurrentReviewer(id);
                if (!currentReviewer || currentReviewer.userId !== user.id) {
                    return ResponseUtil.error(
                        res,
                        'Only the current reviewer can submit at this stage',
                        403,
                        'FORBIDDEN',
                    );
                }
            }

            const updatedTask = await ApprovalService.submitTask(id);

            // Notifications
            try {
                const actorName =
                    `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
                const actor = { id: req.clerkUserId, name: actorName };
                const taskData = { taskName: updatedTask.name };

                if (updatedTask.approvalStatus === 'COMPLETED') {
                    // Notify all project members that the task is complete
                    const project =
                        await ProjectService.getProjectById(projectId);
                    if (project) {
                        const allUsers = [
                            ...project.owners,
                            ...project.members,
                        ];
                        const recipients = [
                            ...new Set(allUsers.map((u) => u.clerkId)),
                        ].filter((cid) => cid !== req.clerkUserId);
                        if (recipients.length > 0) {
                            triggerNotification(
                                'task-completed',
                                actor,
                                recipients,
                                taskData,
                            );
                        }
                    }
                }
                else {
                    // Notify only the next reviewer — derived from approvalChain
                    const chain = (updatedTask as any).approvalChain ?? [];
                    const reviewerChain = chain
                        .filter((e: any) => e.role === 'REVIEWER')
                        .sort(
                            (a: any, b: any) =>
                                (a.reviewerOrder ?? 0) - (b.reviewerOrder ?? 0),
                        );
                    const nextEntry =
                        reviewerChain[updatedTask.currentReviewerIndex - 1];
                    const nextClerkId = nextEntry?.user?.clerkId;
                    if (nextClerkId && nextClerkId !== req.clerkUserId) {
                        triggerNotification(
                            'task-submitted',
                            actor,
                            [nextClerkId],
                            taskData,
                        );
                    }
                }
            }
            catch (notifErr) {
                logger.error('Failed to send submit notification', {
                    notifErr,
                    taskId: id,
                });
            }

            return ResponseUtil.success(res, updatedTask);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to submit task', {
                error: errorMessage,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to submit task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Reject/return a task to the previous reviewer level
     * POST /projects/:projectId/tasks/:id/reject
     *
     * Only the current reviewer (at IN_REVIEW stage) can reject.
     */
    static async rejectTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const task = await TaskService.getTaskById(id);
            if (!task) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (task.approvalStatus !== 'IN_REVIEW') {
                return ResponseUtil.error(
                    res,
                    'Can only reject a task that is under review',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Only the current reviewer can reject
            const currentReviewer =
                await ApprovalService.getCurrentReviewer(id);
            if (!currentReviewer || currentReviewer.userId !== user.id) {
                return ResponseUtil.error(
                    res,
                    'Only the current reviewer can reject a task',
                    403,
                    'FORBIDDEN',
                );
            }

            const updatedTask = await ApprovalService.rejectTask(id);

            // Notifications
            try {
                const actorName =
                    `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
                const actor = { id: req.clerkUserId, name: actorName };
                const taskData = { taskName: updatedTask.name };

                if (updatedTask.approvalStatus === 'IN_PREPARATION') {
                    // Task returned to preparer — notify all project members
                    const project =
                        await ProjectService.getProjectById(projectId);
                    if (project) {
                        const allUsers = [
                            ...project.owners,
                            ...project.members,
                        ];
                        const recipients = [
                            ...new Set(allUsers.map((u) => u.clerkId)),
                        ].filter((cid) => cid !== req.clerkUserId);
                        if (recipients.length > 0) {
                            triggerNotification(
                                'task-rejected',
                                actor,
                                recipients,
                                taskData,
                            );
                        }
                    }
                }
                else {
                    // Returned to the previous reviewer — derived from approvalChain
                    const chain = (updatedTask as any).approvalChain ?? [];
                    const reviewerChain = chain
                        .filter((e: any) => e.role === 'REVIEWER')
                        .sort(
                            (a: any, b: any) =>
                                (a.reviewerOrder ?? 0) - (b.reviewerOrder ?? 0),
                        );
                    const prevEntry =
                        reviewerChain[updatedTask.currentReviewerIndex - 1];
                    const prevClerkId = prevEntry?.user?.clerkId;
                    if (prevClerkId && prevClerkId !== req.clerkUserId) {
                        triggerNotification(
                            'task-rejected',
                            actor,
                            [prevClerkId],
                            taskData,
                        );
                    }
                }
            }
            catch (notifErr) {
                logger.error('Failed to send reject notification', {
                    notifErr,
                    taskId: id,
                });
            }

            return ResponseUtil.success(res, updatedTask);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to reject task', {
                error: errorMessage,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to reject task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Reopen a completed task (project owners only)
     * POST /projects/:projectId/tasks/:id/reopen
     */
    static async reopenTask(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, id } = req.params;

        try {
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const task = await TaskService.getTaskById(id);
            if (!task) {
                return ResponseUtil.error(
                    res,
                    'Task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (task.approvalStatus !== 'COMPLETED') {
                return ResponseUtil.error(
                    res,
                    'Can only reopen completed tasks',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const isOwner = await ProjectService.isUserOwner(
                projectId,
                user.id,
            );
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can reopen completed tasks',
                    403,
                    'FORBIDDEN',
                );
            }

            const updatedTask = await ApprovalService.reopenTask(id);

            // Notifications — notify all project members that the task was reopened
            try {
                const project = await ProjectService.getProjectById(projectId);
                if (project) {
                    const actorName =
                        `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
                    const allUsers = [...project.owners, ...project.members];
                    const recipients = [
                        ...new Set(allUsers.map((u) => u.clerkId)),
                    ].filter((cid) => cid !== req.clerkUserId);
                    if (recipients.length > 0) {
                        triggerNotification(
                            'task-reopened',
                            { id: req.clerkUserId, name: actorName },
                            recipients,
                            { taskName: updatedTask.name },
                        );
                    }
                }
            }
            catch (notifErr) {
                logger.error('Failed to send reopen notification', {
                    notifErr,
                    taskId: id,
                });
            }

            return ResponseUtil.success(res, updatedTask);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to reopen task', {
                error: errorMessage,
                projectId,
                taskId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to reopen task: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
