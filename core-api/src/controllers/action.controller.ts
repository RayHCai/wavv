import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ActionService } from '../services/action.service';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { WorkspaceService } from '../services/workspace.service';
import { UserService } from '../services/user.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';

export class ActionController {
    /**
     * Get actions for a task
     * GET /api/v1/projects/:projectId/tasks/:taskId/actions
     */
    static async getTaskActions(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { projectId, taskId } = req.params;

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

            // Verify task exists and belongs to the project
            const task = await TaskService.getTaskById(taskId);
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

            const actions = await ActionService.getActionsByEntity(
                'TASK',
                taskId,
            );

            return ResponseUtil.success(res, actions);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch task actions', {
                error: errorMessage,
                taskId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch task actions: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get actions for a project
     * GET /api/v1/projects/:id/actions
     */
    static async getProjectActions(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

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

            const project = await ProjectService.getProjectById(id);
            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const actions = await ActionService.getActionsByEntity(
                'PROJECT',
                id,
            );

            return ResponseUtil.success(res, actions);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch project actions', {
                error: errorMessage,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch project actions: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get actions for a workspace
     * GET /api/v1/workspaces/:id/actions
     */
    static async getWorkspaceActions(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;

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

            const workspace = await WorkspaceService.getWorkspaceById(id);
            if (!workspace) {
                return ResponseUtil.error(
                    res,
                    'Workspace not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const actions = await ActionService.getActionsByEntity(
                'WORKSPACE',
                id,
            );

            return ResponseUtil.success(res, actions);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch workspace actions', {
                error: errorMessage,
                workspaceId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch workspace actions: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
