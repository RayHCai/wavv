import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { prisma } from '@/lib/prisma';
import { SuperAdminService } from '@/services/superAdmin.service';
import { PmEmbeddingService } from '@/services/pm-embedding.service';
import { SectionService } from '@/services/section.service';
import { parsePagination, getFullName } from '@/utils/controller-helpers';

export class SuperAdminController {
    /**
     * GET /api/v1/admin/organizations
     * Paginated list of all organizations with counts.
     */
    static async listOrganizations(req: ServiceAuthRequest, res: Response) {
        try {
            const { page, limit } = parsePagination(req);
            const search = (req.query.search as string) || undefined;
            const active =
                req.query.active !== undefined
                    ? req.query.active === 'true'
                    : undefined;

            const result = await SuperAdminService.listOrganizations({
                page,
                limit,
                search,
                active,
            });

            return ResponseUtil.success(res, result.organizations, 200, {
                pagination: {
                    page: result.page,
                    limit: result.limit,
                    total: result.total,
                    totalPages: Math.ceil(result.total / result.limit),
                },
            });
        }
        catch (error) {
            logger.error('SuperAdmin: listOrganizations error', { error });
            return ResponseUtil.error(res, 'Failed to list organizations', 500);
        }
    }

    /**
     * GET /api/v1/admin/organizations/:organizationId
     * Full detail for a single organization.
     */
    static async getOrganizationDetail(req: ServiceAuthRequest, res: Response) {
        try {
            const { organizationId } = req.params;
            const organization =
                await SuperAdminService.getOrganizationDetail(organizationId);

            if (!organization) {
                return ResponseUtil.error(
                    res,
                    'Organization not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            logger.error('SuperAdmin: getOrganizationDetail error', { error });
            return ResponseUtil.error(res, 'Failed to fetch organization', 500);
        }
    }

    /**
     * POST /api/v1/admin/organizations
     * Create a new organization.
     */
    static async createOrganization(req: ServiceAuthRequest, res: Response) {
        try {
            const { name } = req.body;

            if (!name || typeof name !== 'string' || !name.trim()) {
                return ResponseUtil.error(
                    res,
                    'Organization name is required',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const organization = await SuperAdminService.createOrganization({
                name: name.trim(),
            });

            return ResponseUtil.success(res, organization, 201);
        }
        catch (error) {
            logger.error('SuperAdmin: createOrganization error', { error });
            return ResponseUtil.error(
                res,
                'Failed to create organization',
                500,
            );
        }
    }

    /**
     * POST /api/v1/admin-dashboard/organizations/:organizationId/re-embed-pm
     * Force re-embed all PM entities (projects, tasks, comments) for an org.
     * Fires immediate (non-debounced) embed requests to worker-service.
     */
    static async reEmbedPmEntities(req: ServiceAuthRequest, res: Response) {
        const { organizationId } = req.params;

        try {
            const org = await prisma.organization.findUnique({
                where: { id: organizationId },
                select: { id: true },
            });

            if (!org) {
                return ResponseUtil.error(
                    res,
                    'Organization not found',
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            // Fetch all non-archived projects with memberships
            const projects = await prisma.project.findMany({
                where: { organizationId, isArchived: false },
                include: {
                    memberships: {
                        include: {
                            user: {
                                select: {
                                    firstName: true,
                                    lastName: true,
                                },
                            },
                        },
                    },
                },
            });

            const projectIds = projects.map((p) => p.id);

            // Fetch all tasks across org projects
            const tasks = await prisma.task.findMany({
                where: { projectId: { in: projectIds } },
                include: {
                    project: { select: { id: true, name: true } },
                    createdBy: {
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            const taskIds = tasks.map((t) => t.id);

            // Fetch all comments across org tasks
            const comments = await prisma.taskComment.findMany({
                where: { parentTaskId: { in: taskIds } },
                include: {
                    parentTask: {
                        select: {
                            id: true,
                            name: true,
                            project: {
                                select: { id: true, name: true },
                            },
                        },
                    },
                    createdBy: {
                        select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                        },
                    },
                },
            });

            // Build project embed payloads (need sections per project)
            const projectEntities = await Promise.all(
                projects.map(async (project) => {
                    const sections = await SectionService.getSectionsByProject(
                        project.id,
                    );
                    return {
                        entityId: project.id,
                        entityType: 'project' as const,
                        data: {
                            id: project.id,
                            name: project.name,
                            description: (project as any).description ?? '',
                            organizationId,
                            sections: sections.map((s: any) => ({
                                name: s.name,
                            })),
                            members: (project.memberships ?? []).map(
                                (m: any) => ({
                                    name: getFullName(m.user),
                                }),
                            ),
                        },
                    };
                }),
            );

            const taskEntities = tasks.map((task) => ({
                entityId: task.id,
                entityType: 'task' as const,
                data: {
                    id: task.id,
                    name: task.name,
                    description: (task as any).description ?? '',
                    projectId: task.projectId,
                    projectName: task.project.name,
                    organizationId,
                    createdById: task.createdBy.id,
                    createdByName: getFullName(task.createdBy),
                    ...(task.dueAt ? { dueAt: task.dueAt.toISOString() } : {}),
                },
            }));

            const commentEntities = comments.map((comment) => ({
                entityId: comment.id,
                entityType: 'comment' as const,
                data: {
                    id: comment.id,
                    comment: comment.comment,
                    parentTaskId: comment.parentTaskId,
                    taskName: comment.parentTask.name,
                    projectName: comment.parentTask.project.name,
                    projectId: comment.parentTask.project.id,
                    organizationId,
                    createdById: comment.createdBy.id,
                    createdByName: getFullName(comment.createdBy),
                    ...(comment.resolved !== null
                        ? { isResolved: comment.resolved }
                        : {}),
                },
            }));

            // Dispatch all entity types via batch endpoint
            const allEntities = [
                ...projectEntities,
                ...taskEntities,
                ...commentEntities,
            ];
            if (allEntities.length > 0) {
                await PmEmbeddingService.fireBatch(allEntities, organizationId);
            }

            logger.info('Admin: PM re-embed dispatched', {
                organizationId,
                projects: projects.length,
                tasks: tasks.length,
                comments: comments.length,
            });

            return ResponseUtil.success(res, {
                message: 'PM re-embed initiated',
                queued: {
                    projects: projects.length,
                    tasks: tasks.length,
                    comments: comments.length,
                    total: projects.length + tasks.length + comments.length,
                },
            });
        }
        catch (error) {
            logger.error('SuperAdmin: reEmbedPmEntities error', {
                error,
                organizationId,
            });
            return ResponseUtil.error(
                res,
                'Failed to re-embed PM entities',
                500,
            );
        }
    }
}
