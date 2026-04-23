import { Response } from 'express';

import { WorkspaceService } from '@/services/workspace.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import {
    requireUser,
    requireResource,
    handleControllerError,
} from '@/utils/controller-helpers';
import { prisma } from '@/lib/prisma';

/**
 * Format a workspace response: transform nested workspaceProjects so each
 * project has `owners` and `members` arrays (same shape as project endpoints).
 */
function formatWorkspace(workspace: any) {
    if (!workspace) return workspace;
    const { workspaceProjects, memberships, ...rest } = workspace;

    const formatted: any = { ...rest };

    // Pass through accessType if present
    if (workspace.accessType) {
        formatted.accessType = workspace.accessType;
    }

    // Format workspace memberships into owners/members arrays
    if (memberships) {
        formatted.workspaceOwners = memberships
            .filter((m: any) => m.role === 'OWNER')
            .map((m: any) => m.user);
        formatted.workspaceMembers = memberships
            .filter((m: any) => m.role !== 'OWNER')
            .map((m: any) => m.user);
    }

    // Format workspace projects (existing logic)
    if (workspaceProjects) {
        formatted.workspaceProjects = workspaceProjects.map((wp: any) => {
            const { project, ...wpRest } = wp;
            if (!project) return wp;
            const { memberships: projMemberships = [], ...projRest } = project;
            return {
                ...wpRest,
                project: {
                    ...projRest,
                    owners: projMemberships
                        .filter((m: any) => m.role === 'OWNER')
                        .map((m: any) => m.user),
                    members: projMemberships
                        .filter((m: any) => m.role !== 'OWNER')
                        .map((m: any) => m.user),
                },
            };
        });
    }

    return formatted;
}

export class WorkspaceController {
    /**
     * Create a new workspace
     * POST /api/v1/workspaces
     */
    static async createWorkspace(req: ServiceAuthRequest, res: Response) {
        const { name, description } = req.body;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Workspace name is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            // Get the user's database ID
            const user = await requireUser(req, res);
            if (!user) return;

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User must belong to an organization',
                    400,
                    ErrorCode.VALIDATION_ERROR,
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
                    ErrorCode.INTERNAL_ERROR,
                );
            }

            return ResponseUtil.success(res, formatWorkspace(workspace), 201);
        }
        catch (error) {
            return handleControllerError(res, error, 'create workspace', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Get workspace by ID
     * GET /api/v1/workspaces/:id
     */
    static async getWorkspace(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            // Get the user's database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Fetch workspace first so we can org-scope before access checks
            const workspace = await WorkspaceService.getWorkspaceById(id);

            // Org-scoping: return 404 for workspaces outside the user's org
            if (
                !workspace ||
                workspace.organizationId !== user.organizationId
            ) {
                return ResponseUtil.error(
                    res,
                    'Workspace not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            const accessType = await WorkspaceService.getWorkspaceAccessType(
                id,
                user.id,
            );

            if (accessType === 'none') {
                return ResponseUtil.error(
                    res,
                    'You do not have access to this workspace',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            // For shell access, filter to only accessible projects
            const result: any = { ...workspace, accessType };
            if (accessType === 'shell') {
                const userProjectMemberships =
                    await prisma.projectMembership.findMany({
                        where: { userId: user.id },
                        select: { projectId: true },
                    });
                const accessibleIds = new Set(
                    userProjectMemberships.map((pm) => pm.projectId),
                );
                result.workspaceProjects = workspace.workspaceProjects.filter(
                    (wp) => accessibleIds.has(wp.projectId),
                );
            }

            return ResponseUtil.success(res, formatWorkspace(result));
        }
        catch (error) {
            return handleControllerError(res, error, 'get workspace', {
                workspaceId: id,
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Get all workspaces for the authenticated user
     * GET /api/v1/workspaces
     */
    static async getUserWorkspaces(req: ServiceAuthRequest, res: Response) {
        try {
            // Get the user's database ID
            const user = await requireUser(req, res);
            if (!user) return;

            const workspaces = await WorkspaceService.getUserWorkspaces(
                user.id,
            );

            return ResponseUtil.success(res, workspaces.map(formatWorkspace));
        }
        catch (error) {
            return handleControllerError(res, error, 'get user workspaces', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Update workspace
     * PATCH /api/v1/workspaces/:id
     */
    static async updateWorkspace(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { name, description, order } = req.body;

        if (!name && !description && order === undefined) {
            return ResponseUtil.error(
                res,
                'At least name, description or order must be provided',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            // Only the owner can update the workspace
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can update the workspace',
                    403,
                    ErrorCode.FORBIDDEN,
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
            return handleControllerError(res, error, 'update workspace', {
                workspaceId: id,
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Delete workspace (owner only)
     * DELETE /api/v1/workspaces/:id
     */
    static async deleteWorkspace(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            // Get the user's database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Check if workspace exists and user is owner
            const workspace = await WorkspaceService.getWorkspaceById(id);
            if (!requireResource(workspace, res, 'Workspace')) return;

            if (workspace.ownerId !== user.id) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can delete the workspace',
                    403,
                    ErrorCode.FORBIDDEN,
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
            return handleControllerError(res, error, 'delete workspace', {
                workspaceId: id,
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Reorder workspace
     * PATCH /api/v1/workspaces/:id/reorder
     */
    static async reorderWorkspace(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { order } = req.body;

        if (typeof order !== 'number' || order < 0) {
            return ResponseUtil.error(
                res,
                'Valid order number is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            // Get the authenticated user's database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Only the owner can reorder their workspaces
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);

            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can reorder workspaces',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            const workspace = await WorkspaceService.reorderWorkspace(
                id,
                order,
            );

            return ResponseUtil.success(res, formatWorkspace(workspace));
        }
        catch (error) {
            return handleControllerError(res, error, 'reorder workspace', {
                workspaceId: id,
                order,
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Add a project to workspace (bookmark)
     * POST /api/v1/workspaces/:id/projects
     */
    static async addProjectToWorkspace(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { projectId } = req.body;

        if (!projectId) {
            return ResponseUtil.error(
                res,
                'Project ID is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const workspaceProject =
                await WorkspaceService.addProjectToWorkspace(
                    id,
                    projectId,
                    user.id,
                );

            return ResponseUtil.success(res, workspaceProject, 201);
        }
        catch (error) {
            if (
                error instanceof Error &&
                error.message.includes('already added')
            ) {
                return ResponseUtil.error(
                    res,
                    error.message,
                    409,
                    ErrorCode.CONFLICT,
                );
            }
            return handleControllerError(
                res,
                error,
                'add project to workspace',
                { workspaceId: id, projectId, clerkUserId: req.clerkUserId! },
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
        const { id, projectId } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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
            return handleControllerError(
                res,
                error,
                'remove project from workspace',
                { workspaceId: id, projectId, clerkUserId: req.clerkUserId! },
            );
        }
    }

    /**
     * Get workspace members
     * GET /api/v1/workspaces/:id/members
     */
    static async getMembers(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            // Owner or workspace member can view members
            const accessType = await WorkspaceService.getWorkspaceAccessType(
                id,
                user.id,
            );
            if (accessType !== 'owned' && accessType !== 'member') {
                return ResponseUtil.error(
                    res,
                    'You do not have access to view workspace members',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            const members = await WorkspaceService.getWorkspaceMembers(id);
            return ResponseUtil.success(res, members);
        }
        catch (error) {
            return handleControllerError(res, error, 'get workspace members', {
                workspaceId: id,
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Add a member to a workspace
     * POST /api/v1/workspaces/:id/members
     */
    static async addMember(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { userId, role } = req.body;

        if (!userId) {
            return ResponseUtil.error(
                res,
                'User ID is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            // Only workspace owner can add members
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can add members',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            // Verify the user to add exists
            const userToAdd = await UserService.getUserById(userId);
            if (!requireResource(userToAdd, res, 'User to add')) return;

            const workspace = await WorkspaceService.addMember(
                id,
                userId,
                role,
                {
                    userId: user.id,
                    organizationId: user.organizationId,
                },
            );

            return ResponseUtil.success(res, formatWorkspace(workspace), 201);
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'add member to workspace',
                {
                    workspaceId: id,
                    userId,
                    clerkUserId: req.clerkUserId!,
                },
            );
        }
    }

    /**
     * Remove a member from a workspace
     * DELETE /api/v1/workspaces/:id/members/:userId
     */
    static async removeMember(req: ServiceAuthRequest, res: Response) {
        const { id, userId } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            // Only workspace owner can remove members
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can remove members',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            const workspace = await WorkspaceService.removeMember(id, userId, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, formatWorkspace(workspace));
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'remove member from workspace',
                {
                    workspaceId: id,
                    userId,
                    clerkUserId: req.clerkUserId!,
                },
            );
        }
    }

    /**
     * Update a member's role in a workspace
     * PATCH /api/v1/workspaces/:id/members/:userId/role
     */
    static async updateMemberRole(req: ServiceAuthRequest, res: Response) {
        const { id, userId } = req.params;
        const { role } = req.body;

        if (!role || !['OWNER', 'MEMBER', 'GUEST'].includes(role)) {
            return ResponseUtil.error(
                res,
                'Valid role is required (OWNER, MEMBER, or GUEST)',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            // Only workspace owner can change roles
            const isOwner = await WorkspaceService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only the workspace owner can change member roles',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            const workspace = await WorkspaceService.updateMemberRole(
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
            return handleControllerError(
                res,
                error,
                'update workspace member role',
                {
                    workspaceId: id,
                    userId,
                    role,
                    clerkUserId: req.clerkUserId!,
                },
            );
        }
    }
}
