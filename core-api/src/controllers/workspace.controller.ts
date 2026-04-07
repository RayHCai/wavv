import { Response } from 'express';

import { WorkspaceService } from '@/services/workspace.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';

/**
 * Format a workspace response: transform nested workspaceProjects so each
 * project has `owners` and `members` arrays (same shape as project endpoints).
 */
function formatWorkspace(workspace: any) {
    if (!workspace) return workspace;
    const { workspaceProjects, ...rest } = workspace;
    if (!workspaceProjects) return workspace;
    return {
        ...rest,
        workspaceProjects: workspaceProjects.map((wp: any) => {
            const { project, ...wpRest } = wp;
            if (!project) return wp;
            const { memberships = [], ...projRest } = project;
            return {
                ...wpRest,
                project: {
                    ...projRest,
                    owners: memberships
                        .filter((m: any) => m.role === 'OWNER')
                        .map((m: any) => m.user),
                    members: memberships
                        .filter((m: any) => m.role !== 'OWNER')
                        .map((m: any) => m.user),
                },
            };
        }),
    };
}

export class WorkspaceController {
    /**
     * Create a new workspace
     * POST /api/v1/workspaces
     */
    static async createWorkspace(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { name, description } = req.body;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Workspace name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            // Get the user's database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User must belong to an organization',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const workspace = await WorkspaceService.createWorkspace({
                name,
                description,
                ownerId: user.id,
                organizationId: user.organizationId,
            });

            if (!workspace) {
                return ResponseUtil.error(
                    res,
                    'Failed to create workspace',
                    500,
                    'INTERNAL_SERVER_ERROR',
                );
            }

            return ResponseUtil.success(res, formatWorkspace(workspace), 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create workspace', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to create workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get workspace by ID
     * GET /api/v1/workspaces/:id
     */
    static async getWorkspace(req: ServiceAuthRequest, res: Response) {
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
            // Get the user's database ID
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

            // Only the owner can access the workspace
            if (workspace.ownerId !== user.id) {
                return ResponseUtil.error(
                    res,
                    'You do not have access to this workspace',
                    403,
                    'FORBIDDEN',
                );
            }

            return ResponseUtil.success(res, formatWorkspace(workspace));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get workspace', {
                error: errorMessage,
                workspaceId: id,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to get workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all workspaces for the authenticated user
     * GET /api/v1/workspaces
     */
    static async getUserWorkspaces(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        try {
            // Get the user's database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const workspaces = await WorkspaceService.getUserWorkspaces(
                user.id,
            );

            return ResponseUtil.success(res, workspaces.map(formatWorkspace));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get user workspaces', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to get user workspaces: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update workspace
     * PATCH /api/v1/workspaces/:id
     */
    static async updateWorkspace(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { name, description, order } = req.body;

        if (!name && !description && order === undefined) {
            return ResponseUtil.error(
                res,
                'At least name, description or order must be provided',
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

            // Only the owner can update the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can update the workspace',
                    403,
                    'FORBIDDEN',
                );
            }

            const workspace = await WorkspaceService.updateWorkspace(
                id,
                { name, description, order },
                { userId: user.id, organizationId: user.organizationId },
            );

            return ResponseUtil.success(res, formatWorkspace(workspace));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update workspace', {
                error: errorMessage,
                workspaceId: id,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to update workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete workspace (owner only)
     * DELETE /api/v1/workspaces/:id
     */
    static async deleteWorkspace(req: ServiceAuthRequest, res: Response) {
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
            // Get the user's database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if workspace exists and user is owner
            const workspace = await WorkspaceService.getWorkspaceById(id);

            if (!workspace) {
                return ResponseUtil.error(
                    res,
                    'Workspace not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (workspace.ownerId !== user.id) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can delete the workspace',
                    403,
                    'FORBIDDEN',
                );
            }

            await WorkspaceService.deleteWorkspace(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, {
                message: 'Workspace deleted successfully',
                workspaceId: id,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete workspace', {
                error: errorMessage,
                workspaceId: id,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Reorder workspace
     * PATCH /api/v1/workspaces/:id/reorder
     */
    static async reorderWorkspace(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { order } = req.body;

        if (typeof order !== 'number' || order < 0) {
            return ResponseUtil.error(
                res,
                'Valid order number is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            // Get the authenticated user's database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);

            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Only the owner can reorder their workspaces
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can reorder workspaces',
                    403,
                    'FORBIDDEN',
                );
            }

            const workspace = await WorkspaceService.reorderWorkspace(
                id,
                order,
            );

            return ResponseUtil.success(res, formatWorkspace(workspace));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to reorder workspace', {
                error: errorMessage,
                workspaceId: id,
                order,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to reorder workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Add a project to workspace (bookmark)
     * POST /api/v1/workspaces/:id/projects
     */
    static async addProjectToWorkspace(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { projectId } = req.body;

        if (!projectId) {
            return ResponseUtil.error(
                res,
                'Project ID is required',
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

            const workspaceProject =
                await WorkspaceService.addProjectToWorkspace(
                    id,
                    projectId,
                    user.id,
                );

            return ResponseUtil.success(res, workspaceProject, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add project to workspace', {
                error: errorMessage,
                workspaceId: id,
                projectId,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to add project to workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Remove a project from workspace (unbookmark)
     * DELETE /api/v1/workspaces/:id/projects/:projectId
     */
    static async removeProjectFromWorkspace(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id, projectId } = req.params;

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

            await WorkspaceService.removeProjectFromWorkspace(
                id,
                projectId,
                user.id,
            );

            return ResponseUtil.success(res, {
                message: 'Project removed from workspace',
                workspaceId: id,
                projectId,
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove project from workspace', {
                error: errorMessage,
                workspaceId: id,
                projectId,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to remove project from workspace: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
