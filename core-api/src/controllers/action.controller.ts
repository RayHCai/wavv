import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '../types';
import { ActionService } from '../services/action.service';
import { TaskService } from '../services/task.service';
import { ProjectService } from '../services/project.service';
import { WorkspaceService } from '../services/workspace.service';
import { ResponseUtil } from '../utils/response';
import {
    handleControllerError,
    requireResource,
} from '../utils/controller-helpers';

export class ActionController {
    /**
     * Get actions for a task
     * GET /admin-dashboard/organizations/:organizationId/projects/:projectId/tasks/:taskId/actions
     */
    static async getTaskActions(req: ServiceAuthRequest, res: Response) {
        const { projectId, taskId } = req.params;

        try {
            const task = await TaskService.getTaskById(taskId);
            if (!requireResource(task, res, 'Task')) return;

            if (task.projectId !== projectId) {
                return ResponseUtil.error(
                    res,
                    'Task does not belong to this project',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const actions = await ActionService.getActionsByEntity(
                'TASK',
                taskId,
            );

            return ResponseUtil.success(res, actions);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch task actions', {
                taskId,
            });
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
            if (!requireResource(project, res, 'Project')) return;

            const actions = await ActionService.getActionsByEntity(
                'PROJECT',
                id,
            );

            return ResponseUtil.success(res, actions);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch project actions', {
                projectId: id,
            });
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
            if (!requireResource(workspace, res, 'Workspace')) return;

            const actions = await ActionService.getActionsByEntity(
                'WORKSPACE',
                id,
            );

            return ResponseUtil.success(res, actions);
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'fetch workspace actions',
                { workspaceId: id },
            );
        }
    }
}
