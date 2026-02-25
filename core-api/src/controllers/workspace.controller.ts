import { Response } from 'express';

import { WorkspaceService } from '@/services/workspace.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';
import { triggerNotification } from '@/lib/knock';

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

            const allUsers = [...workspace.owners, ...workspace.members];
            const recipients = [
                ...new Set(allUsers.map((u) => u.clerkId)),
            ].filter((id) => id !== req.clerkUserId);
            if (recipients.length > 0) {
                triggerNotification(
                    'workspace-created',
                    {
                        id: req.clerkUserId,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    recipients,
                    { workspaceName: workspace.name },
                );
            }

            return ResponseUtil.success(res, workspace, 201);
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

            // Check if user is a member of the workspace
            const isMember = await WorkspaceService.isUserMember(id, user.id);

            if (!isMember) {
                return ResponseUtil.error(
                    res,
                    'You do not have access to this workspace',
                    403,
                    'FORBIDDEN',
                );
            }

            return ResponseUtil.success(res, workspace);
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

            return ResponseUtil.success(res, workspaces);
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
            const workspace = await WorkspaceService.updateWorkspace(id, {
                name,
                description,
                order,
            });

            if (workspace && (name || description)) {
                const actorUser = await UserService.findUserByClerkId(
                    req.clerkUserId,
                );
                const allUsers = [
                    ...(workspace.owners ?? []),
                    ...(workspace.members ?? []),
                ];
                const recipients = [
                    ...new Set(
                        allUsers.map((u: { clerkId: string }) => u.clerkId),
                    ),
                ].filter((id) => id !== req.clerkUserId);
                if (recipients.length > 0) {
                    triggerNotification(
                        'workspace-updated',
                        {
                            id: req.clerkUserId,
                            name: `${actorUser?.firstName ?? ''} ${actorUser?.lastName ?? ''}`.trim(),
                        },
                        recipients,
                        { workspaceName: workspace.name },
                    );
                }
            }

            return ResponseUtil.success(res, workspace);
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
     * Add a member to workspace
     * POST /api/v1/workspaces/:id/members
     */
    static async addMember(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { userId } = req.body;

        if (!userId) {
            return ResponseUtil.error(
                res,
                'User ID is required',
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

            // Check if user is an owner of the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only workspace owners can add members',
                    403,
                    'FORBIDDEN',
                );
            }

            // Verify the user to be added exists
            const userToAdd = await UserService.getUserById(userId);

            if (!userToAdd) {
                return ResponseUtil.error(
                    res,
                    'User to add not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const workspace = await WorkspaceService.addMember(id, userId);

            return ResponseUtil.success(res, workspace);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add member', {
                error: errorMessage,
                workspaceId: id,
                userId,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to add member: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Remove a member from workspace
     * DELETE /api/v1/workspaces/:id/members/:userId
     */
    static async removeMember(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id, userId } = req.params;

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

            // Check if user is an owner of the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only workspace owners can remove members',
                    403,
                    'FORBIDDEN',
                );
            }

            const workspace = await WorkspaceService.removeMember(id, userId);

            return ResponseUtil.success(res, workspace);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove member', {
                error: errorMessage,
                workspaceId: id,
                userId,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to remove member: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Add an owner to workspace
     * POST /api/v1/workspaces/:id/owners
     */
    static async addOwner(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { userId } = req.body;

        if (!userId) {
            return ResponseUtil.error(
                res,
                'User ID is required',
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

            // Check if user is an owner of the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only workspace owners can add other owners',
                    403,
                    'FORBIDDEN',
                );
            }

            // Verify the user to be added exists
            const userToAdd = await UserService.getUserById(userId);

            if (!userToAdd) {
                return ResponseUtil.error(
                    res,
                    'User to add not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const workspace = await WorkspaceService.addOwner(id, userId);

            return ResponseUtil.success(res, workspace);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add owner', {
                error: errorMessage,
                workspaceId: id,
                userId,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to add owner: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Remove an owner from workspace
     * DELETE /api/v1/workspaces/:id/owners/:userId
     */
    static async removeOwner(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id, userId } = req.params;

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

            // Check if user is an owner of the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only workspace owners can remove other owners',
                    403,
                    'FORBIDDEN',
                );
            }

            // Get the workspace to check if there will be at least one owner remaining
            const workspace = await WorkspaceService.getWorkspaceById(id);

            if (!workspace) {
                return ResponseUtil.error(
                    res,
                    'Workspace not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (workspace.owners.length <= 1) {
                return ResponseUtil.error(
                    res,
                    'Cannot remove the last owner from the workspace',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const updatedWorkspace = await WorkspaceService.removeOwner(
                id,
                userId,
            );

            return ResponseUtil.success(res, updatedWorkspace);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove owner', {
                error: errorMessage,
                workspaceId: id,
                userId,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to remove owner: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete workspace (admin only)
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

            // Check if workspace exists
            const workspace = await WorkspaceService.getWorkspaceById(id);

            if (!workspace) {
                return ResponseUtil.error(
                    res,
                    'Workspace not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is an owner
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only workspace owners can delete the workspace',
                    403,
                    'FORBIDDEN',
                );
            }

            // Capture members before deletion for notification
            const allUsers = [...workspace.owners, ...workspace.members];
            const recipients = [
                ...new Set(allUsers.map((u) => u.clerkId)),
            ].filter((cid) => cid !== req.clerkUserId);
            const workspaceName = workspace.name;

            await WorkspaceService.deleteWorkspace(id, user.id);

            if (recipients.length > 0) {
                triggerNotification(
                    'workspace-deleted',
                    {
                        id: req.clerkUserId,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    recipients,
                    { workspaceName },
                );
            }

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

            // Check if user is an owner of the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only workspace owners can reorder workspaces',
                    403,
                    'FORBIDDEN',
                );
            }

            const workspace = await WorkspaceService.reorderWorkspace(
                id,
                order,
            );

            return ResponseUtil.success(res, workspace);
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
}
