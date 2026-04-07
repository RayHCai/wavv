import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';
import { CustomFieldService } from '../services/customField.service';
import { DataType } from '@prisma/client';

import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { triggerNotification } from '../lib/knock';

function formatProject(project: any) {
    const { memberships = [], ...rest } = project;
    return {
        ...rest,
        owners: memberships
            .filter((m: any) => m.role === 'OWNER')
            .map((m: any) => m.user),
        members: memberships
            .filter((m: any) => m.role !== 'OWNER')
            .map((m: any) => m.user),
    };
}

export class ProjectController {
    /**
     * Create a new project
     * POST /api/v1/projects
     */
    static async createProject(req: ServiceAuthRequest, res: Response) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        // Validate request body
        const { name, description, dueDate } = req.body;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Project name is required',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            // Get user database ID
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

            // Create project
            const project = await ProjectService.createProject({
                name,
                description,
                dueDate: dueDate ? new Date(dueDate) : undefined,
                ownerId: user.id,
                organizationId: user.organizationId,
            });

            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Failed to create project',
                    500,
                    'INTERNAL_SERVER_ERROR',
                );
            }

            // Create default custom fields for the project
            await CustomFieldService.createCustomField({
                name: 'Preparer',
                dataType: DataType.USER,
                required: true,
                projectId: project.id,
                createdById: user.id,
            });

            const allUsers = (project.memberships ?? []).map(
                (m: any) => m.user,
            );
            const recipients = [
                ...new Set(allUsers.map((u: any) => u.clerkId)),
            ].filter((id) => id !== req.clerkUserId) as string[];
            if (recipients.length > 0) {
                triggerNotification(
                    'project-created',
                    {
                        id: req.clerkUserId,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    recipients,
                    {
                        projectName: project.name,
                    },
                );
            }

            return ResponseUtil.success(res, formatProject(project), 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to create project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get a project by ID
     * GET /api/v1/projects/:id
     */
    static async getProject(req: ServiceAuthRequest, res: Response) {
        if (!req.authContext) {
            return ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id } = req.params;
        const { userId } = req.authContext;

        try {
            // Check if user is a member of the project
            const isMember = await ProjectService.isUserMember(id, userId);

            if (!isMember) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this project',
                    403,
                    'FORBIDDEN',
                );
            }

            // Get project
            const project = await ProjectService.getProjectById(id);

            if (!project) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, formatProject(project));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch project', {
                error: errorMessage,
                userId,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get projects by workspace
     * GET /api/v1/workspaces/:workspaceId/projects
     */
    static async getProjectsByWorkspace(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        // Check authentication
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { workspaceId } = req.params;

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Get projects
            const projects =
                await ProjectService.getProjectsByWorkspace(workspaceId);

            return ResponseUtil.success(res, projects.map(formatProject));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch projects by workspace', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                workspaceId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch projects: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Get all projects for the authenticated user's organization
     * GET /api/v1/projects/all
     */
    static async getAllProjects(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const search = req.query.search as string | undefined;
        const archived = req.query.archived as
            | 'true'
            | 'false'
            | 'all'
            | undefined;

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

            if (!user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'User must belong to an organization',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            const projects = await ProjectService.getAllProjects(
                user.organizationId,
                { search, archived },
            );

            return ResponseUtil.success(res, projects.map(formatProject));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch projects', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
            });
            return ResponseUtil.error(
                res,
                `Failed to fetch projects: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a project
     * PATCH /api/v1/projects/:id
     */
    static async updateProject(req: ServiceAuthRequest, res: Response) {
        // Check authentication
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

        try {
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!existingProject) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Archived projects are read-only
            if ((existingProject as any).isArchived) {
                return ResponseUtil.error(
                    res,
                    'Archived projects cannot be edited',
                    403,
                    'FORBIDDEN',
                );
            }

            // Check if user is an owner
            const isOwner = await ProjectService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can update the project',
                    403,
                    'FORBIDDEN',
                );
            }

            // Update project
            const project = await ProjectService.updateProject(
                id,
                { name, description, order },
                { userId: user.id, organizationId: user.organizationId },
            );

            if (project && (name || description)) {
                const allUsers = ((project as any).memberships ?? []).map(
                    (m: any) => m.user,
                );
                const recipients = [
                    ...new Set(allUsers.map((u: any) => u.clerkId)),
                ].filter((id) => id !== req.clerkUserId) as string[];
                if (recipients.length > 0) {
                    triggerNotification(
                        'project-updated',
                        {
                            id: req.clerkUserId,
                            name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                        },
                        recipients,
                        {
                            projectName: project.name,
                        },
                    );
                }
            }

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to update project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Delete a project
     * DELETE /api/v1/projects/:id
     */
    static async deleteProject(req: ServiceAuthRequest, res: Response) {
        // Check authentication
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
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!existingProject) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is an owner
            const isOwner = await ProjectService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can delete the project',
                    403,
                    'FORBIDDEN',
                );
            }

            // Capture members before deletion for notification
            const allUsers = ((existingProject as any).memberships ?? []).map(
                (m: any) => m.user,
            );
            const recipients = [
                ...new Set(allUsers.map((u: any) => u.clerkId)),
            ].filter((cid) => cid !== req.clerkUserId) as string[];
            const projectName = existingProject.name;

            // Delete project
            await ProjectService.deleteProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            if (recipients.length > 0) {
                triggerNotification(
                    'project-deleted',
                    {
                        id: req.clerkUserId,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    recipients,
                    { projectName },
                );
            }

            return ResponseUtil.success(res, {
                message: 'Project deleted successfully',
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to delete project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to delete project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Archive a project (soft-delete)
     * PATCH /api/v1/projects/:id/archive
     */
    static async archiveProject(req: ServiceAuthRequest, res: Response) {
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

            const existingProject = await ProjectService.getProjectById(id);
            if (!existingProject) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const isOwner = await ProjectService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can archive the project',
                    403,
                    'FORBIDDEN',
                );
            }

            const project = await ProjectService.archiveProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });
            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to archive project', {
                error: errorMessage,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to archive project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Add a member to a project
     * POST /api/v1/projects/:id/members
     */
    static async addMember(req: ServiceAuthRequest, res: Response) {
        // Check authentication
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
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!existingProject) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is an owner
            const isOwner = await ProjectService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can add members',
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

            // Add member
            const project = await ProjectService.addMember(id, userId, role, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            // Trigger project-assigned notification for the newly added member
            if (userToAdd.clerkId && userToAdd.clerkId !== req.clerkUserId) {
                triggerNotification(
                    'project-assigned',
                    {
                        id: req.clerkUserId!,
                        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
                    },
                    [userToAdd.clerkId],
                    {
                        projectId: id,
                        projectName: existingProject?.name ?? '',
                        projectSlug: existingProject?.slug ?? id,
                    },
                );
            }

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add member to project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
                userId,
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
     * Remove a member from a project
     * DELETE /api/v1/projects/:id/members/:userId
     */
    static async removeMember(req: ServiceAuthRequest, res: Response) {
        // Check authentication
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
            // Get user database ID
            const user = await UserService.findUserByClerkId(req.clerkUserId);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!existingProject) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Check if user is an owner
            const isOwner = await ProjectService.isUserOwner(id, user.id);
            if (!isOwner) {
                return ResponseUtil.error(
                    res,
                    'Only project owners can remove members',
                    403,
                    'FORBIDDEN',
                );
            }

            // Remove member
            const project = await ProjectService.removeMember(id, userId, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove member from project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
                userId,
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
     * Get project members
     * GET /api/v1/projects/:id/members
     */
    static async getMembers(req: ServiceAuthRequest, res: Response) {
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
            const members = await ProjectService.getProjectMembers(id);
            return ResponseUtil.success(res, members);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to get project members', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to get project members: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Update a member's role in a project
     * PATCH /api/v1/projects/:id/members/:userId/role
     */
    static async updateMemberRole(req: ServiceAuthRequest, res: Response) {
        if (!req.clerkUserId) {
            return ResponseUtil.error(
                res,
                'User not authenticated',
                401,
                'UNAUTHORIZED',
            );
        }

        const { id, userId } = req.params;
        const { role } = req.body;

        if (!role || !['OWNER', 'MEMBER', 'GUEST'].includes(role)) {
            return ResponseUtil.error(
                res,
                'Valid role is required (OWNER, MEMBER, or GUEST)',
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

            const project = await ProjectService.updateMemberRole(
                id,
                userId,
                role,
                {
                    userId: user.id,
                    organizationId: user.organizationId,
                },
            );

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to update project member role', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
                userId,
                role,
            });

            if (errorMessage.includes('not found')) {
                return ResponseUtil.error(res, errorMessage, 404, 'NOT_FOUND');
            }

            if (errorMessage.includes('at least one owner')) {
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    400,
                    'VALIDATION_ERROR',
                );
            }

            return ResponseUtil.error(
                res,
                `Failed to update member role: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Reorder project
     * PATCH /api/v1/projects/:id/reorder
     */
    static async reorderProject(req: ServiceAuthRequest, res: Response) {
        // Check authentication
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
            // Note: Permission check (PROJECT_EDIT) is handled by middleware
            const project = await ProjectService.reorderProject(id, order);

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to reorder project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
                order,
            });
            return ResponseUtil.error(
                res,
                `Failed to reorder project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Copy a project to its current workspace
     * POST /api/v1/projects/:id/copy
     */
    static async copyProject(req: ServiceAuthRequest, res: Response) {
        // Check authentication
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

            // Note: Permission check (PROJECT_EDIT) is handled by middleware
            const copiedProject = await ProjectService.copyProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            if (!copiedProject) {
                return ResponseUtil.error(
                    res,
                    'Project not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, copiedProject, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to copy project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to copy project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Lock a project (Project Manager only)
     * PATCH /api/v1/projects/:id/lock
     */
    static async lockProject(req: ServiceAuthRequest, res: Response) {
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

            const project = await ProjectService.lockProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, formatProject(project));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to lock project', {
                error: errorMessage,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to lock project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Unlock a project (Project Manager only)
     * PATCH /api/v1/projects/:id/unlock
     */
    static async unlockProject(req: ServiceAuthRequest, res: Response) {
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

            const project = await ProjectService.unlockProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, formatProject(project));
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to unlock project', {
                error: errorMessage,
                projectId: id,
            });
            return ResponseUtil.error(
                res,
                `Failed to unlock project: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }
}
