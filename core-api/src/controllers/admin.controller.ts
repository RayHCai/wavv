import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { prisma } from '@/lib/prisma';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { DocumentService } from '@/services/document.service';
import { s3Service } from '@/services/s3.service';
import { SQSService } from '@/services/sqs.service';

export class AdminController {
    /**
     * GET /api/v1/admin/check
     * Returns whether the current user is a super-admin.
     */
    static async checkAccess(req: ServiceAuthRequest, res: Response) {
        // Check DB-level flag first, then fall back to env var list
        let isSuperAdmin = false;

        if (req.clerkUserId) {
            const user = await prisma.user.findUnique({
                where: { clerkId: req.clerkUserId, deletedAt: null },
                select: { isSuperAdmin: true },
            });
            isSuperAdmin = user?.isSuperAdmin ?? false;
        }

        if (!isSuperAdmin) {
            isSuperAdmin = config.admin.superAdminClerkIds.includes(
                req.clerkUserId ?? '',
            );
        }

        return ResponseUtil.success(res, { isSuperAdmin });
    }

    /**
     * GET /api/v1/admin/stats
     * Dashboard stats: total orgs, users, documents, chats, etc.
     */
    static async getDashboardStats(_req: ServiceAuthRequest, res: Response) {
        try {
            const [
                totalOrganizations,
                totalUsers,
                totalDocuments,
                totalChats,
                totalProjects,
                totalTasks,
                totalWorkspaces,
            ] = await Promise.all([
                prisma.organization.count(),
                prisma.user.count({ where: { deletedAt: null } }),
                prisma.document.count({ where: { deletedAt: null } }),
                prisma.chatConversation.count(),
                prisma.project.count(),
                prisma.task.count(),
                prisma.workspace.count(),
            ]);

            return ResponseUtil.success(res, {
                totalOrganizations,
                totalUsers,
                totalDocuments,
                totalChats,
                totalProjects,
                totalTasks,
                totalWorkspaces,
            });
        }
        catch (error) {
            logger.error('Admin stats error', { error });
            return ResponseUtil.error(res, 'Failed to fetch stats', 500);
        }
    }

    /**
     * GET /api/v1/admin/organizations?search=term
     * Search organizations by name or ID.
     */
    static async searchOrganizations(req: ServiceAuthRequest, res: Response) {
        const search = (req.query.search as string) || '';
        const limit = Math.min(
            parseInt((req.query.limit as string) || '20', 10),
            50,
        );

        try {
            const organizations = await prisma.organization.findMany({
                where: search
                    ? {
                        OR: [
                            {
                                name: {
                                    contains: search,
                                    mode: 'insensitive',
                                },
                            },
                            { id: { contains: search } },
                            {
                                slug: {
                                    contains: search,
                                    mode: 'insensitive',
                                },
                            },
                        ],
                    }
                    : {},
                select: {
                    id: true,
                    name: true,
                    slug: true,
                    active: true,
                    industry: true,
                    size: true,
                    createdAt: true,
                    _count: {
                        select: {
                            users: true,
                            documents: true,
                            workspaces: true,
                            projects: true,
                            chatConversations: true,
                        },
                    },
                },
                orderBy: { createdAt: 'desc' },
                take: limit,
            });

            return ResponseUtil.success(res, organizations);
        }
        catch (error) {
            logger.error('Admin org search error', { error });
            return ResponseUtil.error(
                res,
                'Failed to search organizations',
                500,
            );
        }
    }

    /**
     * GET /api/v1/admin/organizations/:id
     * Detailed organization view with all related data counts and user list.
     */
    static async getOrganizationDetail(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        try {
            const organization = await prisma.organization.findUnique({
                where: { id },
                include: {
                    users: {
                        where: { deletedAt: null },
                        select: {
                            id: true,
                            email: true,
                            firstName: true,
                            lastName: true,
                            organizationRole: true,
                            createdAt: true,
                            guestExpiresAt: true,
                        },
                        orderBy: { createdAt: 'asc' },
                    },
                    workspaces: {
                        select: {
                            id: true,
                            name: true,
                            isPersonal: true,
                            createdAt: true,
                            ownerId: true,
                            _count: {
                                select: { workspaceProjects: true },
                            },
                        },
                        orderBy: { createdAt: 'asc' },
                    },
                    _count: {
                        select: {
                            documents: true,
                            chatConversations: true,
                            projects: true,
                            serviceJobs: true,
                            agentTasks: true,
                        },
                    },
                },
            });

            if (!organization) {
                return ResponseUtil.error(
                    res,
                    'Organization not found',
                    404,
                    'NOT_FOUND',
                );
            }

            return ResponseUtil.success(res, organization);
        }
        catch (error) {
            logger.error('Admin org detail error', { error, id });
            return ResponseUtil.error(res, 'Failed to fetch organization', 500);
        }
    }

    /**
     * GET /api/v1/admin/users?search=term
     * Search users across all organizations.
     */
    static async searchUsers(req: ServiceAuthRequest, res: Response) {
        const search = (req.query.search as string) || '';
        const limit = Math.min(
            parseInt((req.query.limit as string) || '20', 10),
            50,
        );

        try {
            const users = await prisma.user.findMany({
                where: {
                    deletedAt: null,
                    ...(search
                        ? {
                            OR: [
                                {
                                    email: {
                                        contains: search,
                                        mode: 'insensitive' as const,
                                    },
                                },
                                {
                                    firstName: {
                                        contains: search,
                                        mode: 'insensitive' as const,
                                    },
                                },
                                {
                                    lastName: {
                                        contains: search,
                                        mode: 'insensitive' as const,
                                    },
                                },
                            ],
                        }
                        : {}),
                },
                select: {
                    id: true,
                    email: true,
                    firstName: true,
                    lastName: true,
                    organizationRole: true,
                    organizationId: true,
                    createdAt: true,
                    organization: {
                        select: { id: true, name: true },
                    },
                },
                orderBy: { createdAt: 'desc' },
                take: limit,
            });

            return ResponseUtil.success(res, users);
        }
        catch (error) {
            logger.error('Admin user search error', { error });
            return ResponseUtil.error(res, 'Failed to search users', 500);
        }
    }

    /**
     * GET /api/v1/admin/documents?search=term
     * Search documents across all organizations.
     */
    static async searchDocuments(req: ServiceAuthRequest, res: Response) {
        const search = (req.query.search as string) || '';
        const limit = Math.min(
            parseInt((req.query.limit as string) || '20', 10),
            50,
        );

        try {
            const documents = await prisma.document.findMany({
                where: {
                    deletedAt: null,
                    ...(search
                        ? {
                            OR: [
                                {
                                    originalName: {
                                        contains: search,
                                        mode: 'insensitive' as const,
                                    },
                                },
                                {
                                    filename: {
                                        contains: search,
                                        mode: 'insensitive' as const,
                                    },
                                },
                            ],
                        }
                        : {}),
                },
                select: {
                    id: true,
                    filename: true,
                    originalName: true,
                    filesize: true,
                    mimeType: true,
                    status: true,
                    source: true,
                    createdAt: true,
                    organization: {
                        select: { id: true, name: true },
                    },
                },
                orderBy: { createdAt: 'desc' },
                take: limit,
            });

            return ResponseUtil.success(res, documents);
        }
        catch (error) {
            logger.error('Admin doc search error', { error });
            return ResponseUtil.error(res, 'Failed to search documents', 500);
        }
    }

    /**
     * DELETE /api/v1/admin/documents/:id
     * Delete a document (super-admin only, no org restriction).
     * Sets DELETING status, removes S3 files, publishes SQS for Weaviate cleanup.
     */
    static async deleteDocument(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        if (!id) {
            return ResponseUtil.error(res, 'Document ID is required', 400);
        }

        try {
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                return ResponseUtil.success(res, {
                    message: 'Document already deleted',
                    alreadyDeleted: true,
                });
            }

            if (document.status === 'DELETING' || document.deletedAt) {
                return ResponseUtil.success(res, {
                    message: 'Document already deleted',
                    alreadyDeleted: true,
                });
            }

            // Set status to DELETING
            const deletingDoc = await DocumentService.deleteDocument(id);

            if (!deletingDoc) {
                return ResponseUtil.success(res, {
                    message: 'Document already deleted',
                    alreadyDeleted: true,
                });
            }

            // Delete S3 files (non-blocking failures)
            const s3Deletions = [];

            if (document.s3Key) {
                s3Deletions.push(
                    s3Service.deleteFile(document.s3Key).catch((error) => {
                        logger.error(
                            'Admin: Failed to delete original S3 file',
                            {
                                error,
                                s3Key: document.s3Key,
                                documentId: id,
                            },
                        );
                    }),
                );
            }

            if (document.ocrS3Key) {
                s3Deletions.push(
                    s3Service.deleteFile(document.ocrS3Key).catch((error) => {
                        logger.error('Admin: Failed to delete OCR S3 file', {
                            error,
                            ocrS3Key: document.ocrS3Key,
                            documentId: id,
                        });
                    }),
                );
            }

            await Promise.all(s3Deletions);

            // Publish deletion message to SQS for Weaviate cleanup
            try {
                await SQSService.publishMessage({
                    messageType: 'delete-document',
                    data: {
                        documentId: document.id,
                        organizationId: document.organizationId,
                        s3Key: document.s3Key,
                        ocrS3Key: document.ocrS3Key,
                    },
                    queueUrl: config.aws.sqs.deletionQueueUrl,
                });
            }
            catch (sqsError) {
                logger.error('Admin: Failed to publish deletion SQS message', {
                    error: sqsError,
                    documentId: id,
                });
            }

            logger.info('Admin deleted document', {
                documentId: id,
                organizationId: document.organizationId,
                adminClerkId: req.clerkUserId,
            });

            return ResponseUtil.success(res, {
                message: 'Document deletion initiated',
                documentId: id,
            });
        }
        catch (error) {
            logger.error('Admin document deletion error', {
                error,
                documentId: id,
            });
            return ResponseUtil.error(res, 'Failed to delete document', 500);
        }
    }
}
