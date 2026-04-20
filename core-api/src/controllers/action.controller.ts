import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ActionService } from '../services/action.service';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { WorkspaceService } from '../services/workspace.service';
import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';

export class ActionController {
    /**
     * Get actions for a task
     * GET /admin-dashboard/organizations/:organizationId/projects/:projectId/tasks/:taskId/actions
     */
    static async getTaskActions(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId } = req.params;

        try {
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
     * GET /admin-dashboard/organizations/:organizationId/projects/:id/actions
     */
    static async getProjectActions(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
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
     * GET /admin-dashboard/organizations/:organizationId/workspaces/:id/actions
     */
    static async getWorkspaceActions(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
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
