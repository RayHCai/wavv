import { Response } from 'express';

import { SidebarService } from '@/services/sidebar.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import {
    requireUser,
    handleControllerError,
    requireWorkspaceOwner,
} from '@/utils/controller-helpers';

export class SidebarController {
    /**
     * Get unified sidebar items
     * GET /api/v1/sidebar
     */
    static async getSidebarItems(req: ServiceAuthRequest, res: Response) {
        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const items = await SidebarService.getSidebarItems(user.id);
            return ResponseUtil.success(res, items);
        }
        catch (error) {
            return handleControllerError(res, error, 'get sidebar items', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Batch reorder top-level sidebar items
     * PATCH /api/v1/sidebar/reorder
     */
    static async reorderTopLevel(req: ServiceAuthRequest, res: Response) {
        const { items } = req.body;

        if (!Array.isArray(items) || items.length === 0) {
            return ResponseUtil.error(
                res,
                'Items array is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            await SidebarService.reorderTopLevel(user.id, items);
            return ResponseUtil.success(res, { message: 'Reorder successful' });
        }
        catch (error) {
            return handleControllerError(res, error, 'reorder sidebar items', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Batch reorder projects within a workspace
     * PATCH /api/v1/sidebar/workspaces/:id/reorder-projects
     */
    static async reorderWorkspaceProjects(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { id } = req.params;
        const { projects } = req.body;

        if (!Array.isArray(projects) || projects.length === 0) {
            return ResponseUtil.error(
                res,
                'Projects array is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            if (!(await requireWorkspaceOwner(res, id, user.id))) return;

            await SidebarService.reorderWorkspaceProjects(id, projects);
            return ResponseUtil.success(res, { message: 'Reorder successful' });
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'reorder workspace projects',
                { workspaceId: id, clerkUserId: req.clerkUserId! },
            );
        }
    }

    /**
     * Move a project between containers
     * POST /api/v1/sidebar/move-project
     */
    static async moveProject(req: ServiceAuthRequest, res: Response) {
        const { projectId, sourceWorkspaceId, targetWorkspaceId, targetOrder } =
            req.body;

        if (!projectId) {
            return ResponseUtil.error(
                res,
                'Project ID is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (typeof targetOrder !== 'number') {
            return ResponseUtil.error(
                res,
                'Target order is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            await SidebarService.moveProject(
                user.id,
                projectId,
                sourceWorkspaceId ?? null,
                targetWorkspaceId ?? null,
                targetOrder,
            );

            return ResponseUtil.success(res, { message: 'Project moved' });
        }
        catch (error) {
            return handleControllerError(res, error, 'move project', {
                projectId,
                clerkUserId: req.clerkUserId!,
            });
        }
    }
}
