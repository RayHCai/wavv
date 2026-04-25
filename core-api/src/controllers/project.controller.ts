import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { ProjectService } from '@/services/project.service';
import { UserService } from '@/services/user.service';
import { CustomFieldService } from '@/services/customField.service';
import { DataType } from '@prisma/client';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { triggerNotification } from '@/lib/knock';
import {
    requireUser,
    requireResource,
    requireProjectOwner,
    handleControllerError,
    notifyMembers,
    getFullName,
    validateMembershipRole,
} from '@/utils/controller-helpers';
import { PmEmbeddingService } from '@/services/pm-embedding.service';
import { SectionService } from '@/services/section.service';

/**
 * Build a PM-embed-friendly data object for a project, including
 * sections and members that the worker serializer can use.
 */
async function buildProjectEmbedData(
    project: any,
    organizationId: string,
): Promise<Record<string, unknown>> {
    const sections = await SectionService.getSectionsByProject(project.id);
    const memberships: any[] = project.memberships ?? [];

    return {
        id: project.id,
        name: project.name,
        description: project.description ?? '',
        organizationId,
        sections: sections.map((s: any) => ({ name: s.name })),
        members: memberships.map((m: any) => ({
            name: getFullName(m.user),
        })),
    };
}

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
        // Validate request body
        const { name, description, dueDate } = req.body;

        if (!name) {
            return ResponseUtil.error(
                res,
                'Project name is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            // Get user database ID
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
                    ErrorCode.INTERNAL_ERROR,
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

            notifyMembers(
                (project.memberships ?? []) as Array<{
                    user: { clerkId: string };
                }>,
                'project-created',
                {
                    clerkId: req.clerkUserId!,
                    name: getFullName(user),
                },
                { projectName: project.name },
            );

            PmEmbeddingService.scheduleEmbed(
                project.id,
                'project',
                user.organizationId!,
                await buildProjectEmbedData(project, user.organizationId!),
            );

            return ResponseUtil.success(res, formatProject(project), 201);
        }
        catch (error) {
            return handleControllerError(res, error, 'create project', {
                clerkUserId: req.clerkUserId!,
            });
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
                ErrorCode.UNAUTHORIZED,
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
                    ErrorCode.FORBIDDEN,
                );
            }

            // Get project
            const project = await ProjectService.getProjectById(id);
            if (!requireResource(project, res, 'Project')) return;

            return ResponseUtil.success(res, formatProject(project));
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch project', {
                userId,
                projectId: id,
            });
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
        const { workspaceId } = req.params;

        try {
            // Get user database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Get projects
            const projects =
                await ProjectService.getProjectsByWorkspace(workspaceId);

            return ResponseUtil.success(res, projects.map(formatProject));
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'fetch projects by workspace',
                { clerkUserId: req.clerkUserId!, workspaceId },
            );
        }
    }

    /**
     * Get all projects for the authenticated user's organization
     * GET /api/v1/projects/all
     */
    static async getAllProjects(req: ServiceAuthRequest, res: Response) {
        const search = req.query.search as string | undefined;
        const archived = req.query.archived as
            | 'true'
            | 'false'
            | 'all'
            | undefined;

        try {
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

            const projects = await ProjectService.getAllProjects(
                user.organizationId,
                { search, archived },
            );

            return ResponseUtil.success(res, projects.map(formatProject));
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch projects', {
                clerkUserId: req.clerkUserId!,
            });
        }
    }

    /**
     * Update a project
     * PATCH /api/v1/projects/:id
     */
    static async updateProject(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { name, description, order } = req.body;

        try {
            // Get user database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!requireResource(existingProject, res, 'Project')) return;

            // Archived projects are read-only
            if ((existingProject as any).isArchived) {
                return ResponseUtil.error(
                    res,
                    'Archived projects cannot be edited',
                    403,
                    ErrorCode.FORBIDDEN,
                );
            }

            // Check if user is an owner
            if (
                !(await requireProjectOwner(
                    res,
                    id,
                    user.id,
                    'Only project owners can update the project',
                ))
            )
                return;

            // Update project
            const project = await ProjectService.updateProject(
                id,
                { name, description, order },
                { userId: user.id, organizationId: user.organizationId },
            );

            if (project && (name || description)) {
                notifyMembers(
                    ((project as any).memberships ?? []) as Array<{
                        user: { clerkId: string };
                    }>,
                    'project-updated',
                    {
                        clerkId: req.clerkUserId!,
                        name: getFullName(user),
                    },
                    { projectName: project.name },
                );
            }

            if (project) {
                PmEmbeddingService.scheduleEmbed(
                    id,
                    'project',
                    user.organizationId!,
                    await buildProjectEmbedData(project, user.organizationId!),
                );
            }

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            return handleControllerError(res, error, 'update project', {
                clerkUserId: req.clerkUserId!,
                projectId: id,
            });
        }
    }

    /**
     * Delete a project
     * DELETE /api/v1/projects/:id
     */
    static async deleteProject(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            // Get user database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!requireResource(existingProject, res, 'Project')) return;

            // Check if user is an owner
            if (
                !(await requireProjectOwner(
                    res,
                    id,
                    user.id,
                    'Only project owners can delete the project',
                ))
            )
                return;

            // Capture members before deletion for notification
            const projectName = existingProject.name;

            // Delete project
            await ProjectService.deleteProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            PmEmbeddingService.scheduleDelete(
                id,
                'project',
                user.organizationId!,
            );

            notifyMembers(
                ((existingProject as any).memberships ?? []) as Array<{
                    user: { clerkId: string };
                }>,
                'project-deleted',
                {
                    clerkId: req.clerkUserId!,
                    name: getFullName(user),
                },
                { projectName },
            );

            return ResponseUtil.success(res, {
                message: 'Project deleted successfully',
            });
        }
        catch (error) {
            return handleControllerError(res, error, 'delete project', {
                clerkUserId: req.clerkUserId!,
                projectId: id,
            });
        }
    }

    /**
     * Archive a project (soft-delete)
     * PATCH /api/v1/projects/:id/archive
     */
    static async archiveProject(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const existingProject = await ProjectService.getProjectById(id);
            if (!requireResource(existingProject, res, 'Project')) return;

            if (
                !(await requireProjectOwner(
                    res,
                    id,
                    user.id,
                    'Only project owners can archive the project',
                ))
            )
                return;

            const project = await ProjectService.archiveProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            PmEmbeddingService.scheduleDelete(
                id,
                'project',
                user.organizationId!,
            );

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            return handleControllerError(res, error, 'archive project', {
                projectId: id,
            });
        }
    }

    /**
     * Add a member to a project
     * POST /api/v1/projects/:id/members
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
            // Get user database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!requireResource(existingProject, res, 'Project')) return;

            // Check if user is an owner
            if (
                !(await requireProjectOwner(
                    res,
                    id,
                    user.id,
                    'Only project owners can add members',
                ))
            )
                return;

            // Verify the user to be added exists
            const userToAdd = await UserService.getUserById(userId);
            if (!requireResource(userToAdd, res, 'User to add')) return;

            // Add member
            const project = await ProjectService.addMember(id, userId, role, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            // Trigger project-assigned notification for the newly added member
            if (userToAdd.clerkId && userToAdd.clerkId !== req.clerkUserId!) {
                triggerNotification(
                    'project-assigned',
                    {
                        id: req.clerkUserId!,
                        name: getFullName(user),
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
            return handleControllerError(res, error, 'add member to project', {
                clerkUserId: req.clerkUserId!,
                projectId: id,
                userId,
            });
        }
    }

    /**
     * Remove a member from a project
     * DELETE /api/v1/projects/:id/members/:userId
     */
    static async removeMember(req: ServiceAuthRequest, res: Response) {
        const { id, userId } = req.params;

        try {
            // Get user database ID
            const user = await requireUser(req, res);
            if (!user) return;

            // Check if project exists
            const existingProject = await ProjectService.getProjectById(id);
            if (!requireResource(existingProject, res, 'Project')) return;

            // Check if user is an owner
            if (
                !(await requireProjectOwner(
                    res,
                    id,
                    user.id,
                    'Only project owners can remove members',
                ))
            )
                return;

            // Remove member
            const project = await ProjectService.removeMember(id, userId, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            return handleControllerError(
                res,
                error,
                'remove member from project',
                { clerkUserId: req.clerkUserId!, projectId: id, userId },
            );
        }
    }

    /**
     * Get project members
     * GET /api/v1/projects/:id/members
     */
    static async getMembers(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const members = await ProjectService.getProjectMembers(id);
            return ResponseUtil.success(res, members);
        }
        catch (error) {
            return handleControllerError(res, error, 'get project members', {
                clerkUserId: req.clerkUserId!,
                projectId: id,
            });
        }
    }

    /**
     * Update a member's role in a project
     * PATCH /api/v1/projects/:id/members/:userId/role
     */
    static async updateMemberRole(req: ServiceAuthRequest, res: Response) {
        const { id, userId } = req.params;
        const { role } = req.body;

        if (!validateMembershipRole(role, res)) return;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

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

            if (errorMessage.includes('not found')) {
                logger.error('Failed to update project member role', {
                    error: errorMessage,
                    clerkUserId: req.clerkUserId!,
                    projectId: id,
                    userId,
                    role,
                });
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            if (errorMessage.includes('at least one owner')) {
                logger.error('Failed to update project member role', {
                    error: errorMessage,
                    clerkUserId: req.clerkUserId!,
                    projectId: id,
                    userId,
                    role,
                });
                return ResponseUtil.error(
                    res,
                    errorMessage,
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            return handleControllerError(
                res,
                error,
                'update project member role',
                {
                    clerkUserId: req.clerkUserId!,
                    projectId: id,
                    userId,
                    role,
                },
            );
        }
    }

    /**
     * Reorder project
     * PATCH /api/v1/projects/:id/reorder
     */
    static async reorderProject(req: ServiceAuthRequest, res: Response) {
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
            // Note: Permission check (PROJECT_EDIT) is handled by middleware
            const project = await ProjectService.reorderProject(id, order);

            return ResponseUtil.success(res, project);
        }
        catch (error) {
            return handleControllerError(res, error, 'reorder project', {
                clerkUserId: req.clerkUserId!,
                projectId: id,
                order,
            });
        }
    }

    /**
     * Copy a project to its current workspace
     * POST /api/v1/projects/:id/copy
     */
    static async copyProject(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            // Note: Permission check (PROJECT_EDIT) is handled by middleware
            const copiedProject = await ProjectService.copyProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });
            if (!requireResource(copiedProject, res, 'Project')) return;

            return ResponseUtil.success(res, copiedProject, 201);
        }
        catch (error) {
            return handleControllerError(res, error, 'copy project', {
                clerkUserId: req.clerkUserId!,
                projectId: id,
            });
        }
    }

    /**
     * Lock a project (Project Manager only)
     * PATCH /api/v1/projects/:id/lock
     */
    static async lockProject(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const project = await ProjectService.lockProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, formatProject(project));
        }
        catch (error) {
            return handleControllerError(res, error, 'lock project', {
                projectId: id,
            });
        }
    }

    /**
     * Unlock a project (Project Manager only)
     * PATCH /api/v1/projects/:id/unlock
     */
    static async unlockProject(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const user = await requireUser(req, res);
            if (!user) return;

            const project = await ProjectService.unlockProject(id, {
                userId: user.id,
                organizationId: user.organizationId,
            });

            return ResponseUtil.success(res, formatProject(project));
        }
        catch (error) {
            return handleControllerError(res, error, 'unlock project', {
                projectId: id,
            });
        }
    }
}
