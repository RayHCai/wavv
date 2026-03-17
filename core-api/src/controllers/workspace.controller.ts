import { Response } from 'express';

import { WorkspaceService } from '@/services/workspace.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';
import { triggerNotification } from '@/lib/knock';

function formatWorkspace(workspace: any) {
    const { memberships, ...rest } = workspace;
    const owners = (memberships ?? [])
        .filter((m: any) => m.role === 'OWNER')
        .map((m: any) => m.user);
    const members = (memberships ?? [])
        .filter((m: any) => m.role !== 'OWNER')
        .map((m: any) => m.user);
    return { ...rest, owners, members };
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

            const allUsers = (workspace.memberships ?? []).map(
                (m: any) => m.user,
            );
            const recipients = [
                ...new Set(allUsers.map((u: any) => u.clerkId)),
            ].filter((id) => id !== req.clerkUserId) as string[];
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
                user.organizationRole,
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

            const workspace = await WorkspaceService.updateWorkspace(
                id,
                { name, description, order },
                { userId: user.id, organizationId: user.organizationId },
            );

            if (workspace && (name || description)) {
                const allUsers = (workspace.memberships ?? []).map(
                    (m: any) => m.user,
                );
                const recipients = [
                    ...new Set(allUsers.map((u: any) => u.clerkId)),
                ].filter((id) => id !== req.clerkUserId) as string[];
                if (recipients.length > 0) {
                    triggerNotification(
                        'workspace-updated',
                        {
                            id: req.clerkUserId,
                            name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                        },
                        recipients,
                        { workspaceName: workspace.name },
                    );
                }
            }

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
        const { userId, role } = req.body;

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

            const workspace = await WorkspaceService.addMember(
                id,
                userId,
                role,
                {
                    userId: user.id,
                    organizationId: user.organizationId,
                },
            );

            return ResponseUtil.success(res, formatWorkspace(workspace));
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

            const workspace = await WorkspaceService.removeMember(id, userId, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, formatWorkspace(workspace));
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
            const allUsers = (workspace.memberships ?? []).map(
                (m: any) => m.user,
            );
            const recipients = [
                ...new Set(allUsers.map((u: any) => u.clerkId)),
            ].filter((cid) => cid !== req.clerkUserId) as string[];
            const workspaceName = workspace.name;

            await WorkspaceService.deleteWorkspace(id, user.id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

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
}
