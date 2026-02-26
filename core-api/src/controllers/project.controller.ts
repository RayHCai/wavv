import { Response } from 'express';
import { ServiceAuthRequest } from '../types';
import { ProjectService } from '../services/project.service';
import { UserService } from '../services/user.service';
import { CustomFieldService } from '../services/customField.service';
import { DataType } from '@prisma/client';

import { ResponseUtil } from '../utils/response';
import { logger } from '../utils/logger';
import { triggerNotification } from '../lib/knock';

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
        const { name, description, workspaceId, dueDate } = req.body;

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
                workspaceId,
                dueDate: dueDate ? new Date(dueDate) : undefined,
                ownerId: user.id,
                organizationId: user.organizationId,
            });

            // Create default custom fields for the project
            await Promise.all([
                CustomFieldService.createCustomField({
                    name: 'AssignedTo',
                    dataType: DataType.USER,
                    required: true,
                    projectId: project.id,
                    createdById: user.id,
                }),
                CustomFieldService.createCustomField({
                    name: 'Status',
                    dataType: 'CUSTOM' as DataType,
                    required: true,
                    customOptions: ['To Do', 'In Progress', 'Done'],
                    projectId: project.id,
                    createdById: user.id,
                }),
                CustomFieldService.createCustomField({
                    name: 'Primary Reviewer',
                    dataType: DataType.USER,
                    required: true,
                    projectId: project.id,
                    createdById: user.id,
                }),
            ]);

            const allUsers = [...project.owners, ...project.members];
            const recipients = [
                ...new Set(allUsers.map((u) => u.clerkId)),
            ].filter((id) => id !== req.clerkUserId);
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
                        workspaceName: project.workspace?.name ?? '',
                    },
                );
            }

            return ResponseUtil.success(res, project, 201);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to create project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                workspaceId,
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

            // Check if user is a member or owner of the project
            const isMember = await ProjectService.isUserMember(id, user.id);
            const isOwner = await ProjectService.isUserOwner(id, user.id);

            if (!isMember && !isOwner) {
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

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to fetch project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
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

            return ResponseUtil.success(res, projects);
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
        const { name, description, workspaceId, order } = req.body;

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
                    'Only project owners can update the project',
                    403,
                    'FORBIDDEN',
                );
            }

            // Update project
            const project = await ProjectService.updateProject(id, {
                name,
                description,
                workspaceId,
                order,
            });

            if (project && (name || description)) {
                const allUsers = [
                    ...(project.owners ?? []),
                    ...(project.members ?? []),
                ];
                const recipients = [
                    ...new Set(
                        allUsers.map((u: { clerkId: string }) => u.clerkId),
                    ),
                ].filter((id) => id !== req.clerkUserId);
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
                            workspaceName:
                                (project as any).workspace?.name ?? '',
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
            const allUsers = [
                ...existingProject.owners,
                ...existingProject.members,
            ];
            const recipients = [
                ...new Set(allUsers.map((u) => u.clerkId)),
            ].filter((cid) => cid !== req.clerkUserId);
            const projectName = existingProject.name;

            // Delete project
            await ProjectService.deleteProject(id);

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
     * Add an owner to a project
     * POST /api/v1/projects/:id/owners
     */
    static async addOwner(req: ServiceAuthRequest, res: Response) {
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
                    'Only project owners can add other owners',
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

            // Add owner
            const project = await ProjectService.addOwner(id, userId);

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to add owner to project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
                userId,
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
     * Remove an owner from a project
     * DELETE /api/v1/projects/:id/owners/:userId
     */
    static async removeOwner(req: ServiceAuthRequest, res: Response) {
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
                    'Only project owners can remove other owners',
                    403,
                    'FORBIDDEN',
                );
            }

            // Check if the project would have at least one owner left
            if (existingProject.owners.length <= 1) {
                return ResponseUtil.error(
                    res,
                    'Cannot remove the last owner from the project',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            // Remove owner
            const project = await ProjectService.removeOwner(id, userId);

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to remove owner from project', {
                error: errorMessage,
                clerkUserId: req.clerkUserId,
                projectId: id,
                userId,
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
            const project = await ProjectService.addMember(id, userId);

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
            const project = await ProjectService.removeMember(id, userId);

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
            // Note: Permission check (PROJECT_EDIT) is handled by middleware
            const copiedProject = await ProjectService.copyProject(id);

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
}
