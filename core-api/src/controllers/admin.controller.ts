import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { prisma } from '@/lib/prisma';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { DocumentService } from '@/services/document.service';
import { SuperAdminService } from '@/services/superAdmin.service';
import { s3Service } from '@/services/s3.service';
import { SQSService } from '@/services/sqs.service';
import { CrawlerService } from '@/services/crawler.service';

export class AdminController {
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

    /**
     * GET /api/v1/admin-dashboard/stats
     * Extended platform stats including crawl data.
     */
    static async getExtendedStats(_req: ServiceAuthRequest, res: Response) {
        try {
            const [
                platformStats,
                totalServiceJobs,
                activeServiceJobs,
                totalCrawlSources,
                activeCrawlCycles,
                totalUrls,
            ] = await Promise.all([
                SuperAdminService.getPlatformStats(),
                prisma.serviceJob.count(),
                prisma.serviceJob.count({
                    where: {
                        status: { in: ['PENDING', 'IN_PROGRESS'] },
                    },
                }),
                prisma.crawlSource.count(),
                prisma.crawlCycle.count({
                    where: { status: 'RUNNING' },
                }),
                prisma.urlRegistry.count(),
            ]);

            return ResponseUtil.success(res, {
                ...platformStats,
                totalServiceJobs,
                activeServiceJobs,
                totalCrawlSources,
                activeCrawlCycles,
                totalUrls,
            });
        }
        catch (error) {
            logger.error('Admin extended stats error', { error });
            return ResponseUtil.error(res, 'Failed to fetch stats', 500);
        }
    }

    /**
     * GET /api/v1/admin-dashboard/service-jobs
     * Cross-org service jobs (paginated, filterable by status).
     */
    static async getAllServiceJobs(req: ServiceAuthRequest, res: Response) {
        const page = Math.max(
            parseInt((req.query.page as string) || '1', 10),
            1,
        );
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const status = req.query.status as string | undefined;
        const skip = (page - 1) * limit;

        try {
            const where: Record<string, any> = {
                parentJobId: null,
            };
            if (status) {
                where.status = status;
            }

            const [jobs, total] = await Promise.all([
                prisma.serviceJob.findMany({
                    where,
                    include: {
                        organization: {
                            select: { id: true, name: true },
                        },
                        document: {
                            select: {
                                id: true,
                                originalName: true,
                            },
                        },
                        _count: { select: { childJobs: true } },
                    },
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.serviceJob.count({ where }),
            ]);

            return ResponseUtil.success(res, jobs, 200, {
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            });
        }
        catch (error) {
            logger.error('Admin service jobs error', { error });
            return ResponseUtil.error(res, 'Failed to fetch service jobs', 500);
        }
    }

    /**
     * GET /api/v1/admin-dashboard/wavv-documents
     * Documents with ownerType WAVV (paginated, searchable).
     */
    static async getWavvOwnedDocuments(req: ServiceAuthRequest, res: Response) {
        const search = (req.query.search as string) || '';
        const page = Math.max(
            parseInt((req.query.page as string) || '1', 10),
            1,
        );
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const status = req.query.status as string | undefined;
        const skip = (page - 1) * limit;

        try {
            const where: Record<string, any> = {
                ownerType: 'WAVV',
                deletedAt: null,
            };

            if (search) {
                where.OR = [
                    {
                        originalName: {
                            contains: search,
                            mode: 'insensitive',
                        },
                    },
                    {
                        filename: {
                            contains: search,
                            mode: 'insensitive',
                        },
                    },
                ];
            }

            if (status) {
                where.status = status;
            }

            const [documents, total] = await Promise.all([
                prisma.document.findMany({
                    where,
                    select: {
                        id: true,
                        filename: true,
                        originalName: true,
                        filesize: true,
                        mimeType: true,
                        status: true,
                        source: true,
                        ownerType: true,
                        createdAt: true,
                        organization: {
                            select: { id: true, name: true },
                        },
                    },
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.document.count({ where }),
            ]);

            return ResponseUtil.success(res, documents, 200, {
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            });
        }
        catch (error) {
            logger.error('Admin WAVV documents error', { error });
            return ResponseUtil.error(
                res,
                'Failed to fetch WAVV documents',
                500,
            );
        }
    }

    /**
     * PATCH /api/v1/admin-dashboard/.../documents/:id
     * Rename a document (update originalName).
     */
    static async renameDocument(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { originalName } = req.body;

        if (!id) {
            return ResponseUtil.error(res, 'Document ID is required', 400);
        }
        if (!originalName || typeof originalName !== 'string') {
            return ResponseUtil.error(res, 'originalName is required', 400);
        }

        try {
            const doc = await prisma.document.update({
                where: { id },
                data: { originalName },
                select: { id: true, originalName: true },
            });

            return ResponseUtil.success(res, doc);
        }
        catch (error) {
            logger.error('Admin rename document error', { error, id });
            return ResponseUtil.error(res, 'Failed to rename document', 500);
        }
    }

    /**
     * GET /api/v1/admin-dashboard/organizations/:organizationId/chats
     * List all chat conversations for an organization.
     */
    static async getOrgChats(req: ServiceAuthRequest, res: Response) {
        const { organizationId } = req.params;
        const page = Math.max(
            parseInt((req.query.page as string) || '1', 10),
            1,
        );
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const skip = (page - 1) * limit;

        try {
            const where = { organizationId };
            const [conversations, total] = await Promise.all([
                prisma.chatConversation.findMany({
                    where,
                    include: {
                        createdBy: {
                            select: {
                                id: true,
                                email: true,
                                firstName: true,
                                lastName: true,
                            },
                        },
                        _count: { select: { agentTasks: true } },
                    },
                    orderBy: { updatedAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.chatConversation.count({ where }),
            ]);

            return ResponseUtil.success(res, conversations, 200, {
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            });
        }
        catch (error) {
            logger.error('Admin org chats error', { error, organizationId });
            return ResponseUtil.error(res, 'Failed to fetch chats', 500);
        }
    }

    /**
     * GET /api/v1/admin-dashboard/organizations/:organizationId/agent-tasks
     * List all agent tasks for an organization.
     */
    static async getOrgAgentTasks(req: ServiceAuthRequest, res: Response) {
        const { organizationId } = req.params;
        const page = Math.max(
            parseInt((req.query.page as string) || '1', 10),
            1,
        );
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const skip = (page - 1) * limit;

        try {
            const where = { organizationId };
            const [tasks, total] = await Promise.all([
                prisma.agentTask.findMany({
                    where,
                    include: {
                        createdBy: {
                            select: {
                                id: true,
                                email: true,
                                firstName: true,
                                lastName: true,
                            },
                        },
                        response: {
                            select: { id: true },
                        },
                    },
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.agentTask.count({ where }),
            ]);

            return ResponseUtil.success(res, tasks, 200, {
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            });
        }
        catch (error) {
            logger.error('Admin org agent tasks error', {
                error,
                organizationId,
            });
            return ResponseUtil.error(res, 'Failed to fetch agent tasks', 500);
        }
    }

    /**
     * GET /api/v1/admin-dashboard/idempotency-tokens
     * List all idempotency tokens (paginated).
     */
    static async getIdempotencyTokens(req: ServiceAuthRequest, res: Response) {
        const page = Math.max(
            parseInt((req.query.page as string) || '1', 10),
            1,
        );
        const limit = Math.min(
            Math.max(parseInt((req.query.limit as string) || '20', 10), 1),
            100,
        );
        const skip = (page - 1) * limit;
        const operationType = req.query.operationType as string | undefined;

        try {
            const where: Record<string, any> = {};
            if (operationType) where.operationType = operationType;

            const [tokens, total] = await Promise.all([
                prisma.idempotencyToken.findMany({
                    where,
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit,
                }),
                prisma.idempotencyToken.count({ where }),
            ]);

            return ResponseUtil.success(res, tokens, 200, {
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            });
        }
        catch (error) {
            logger.error('Admin idempotency tokens error', { error });
            return ResponseUtil.error(
                res,
                'Failed to fetch idempotency tokens',
                500,
            );
        }
    }

    /**
     * POST /api/v1/admin-dashboard/crawl-sources/:sourceId/trigger
     * Manually trigger a crawl for a given source.
     */
    static async triggerCrawl(req: ServiceAuthRequest, res: Response) {
        const { sourceId } = req.params;
        const { overrideUrls } = req.body || {};

        if (!sourceId) {
            return ResponseUtil.error(res, 'sourceId is required', 400);
        }

        try {
            const source = await prisma.crawlSource.findUnique({
                where: { id: sourceId },
                select: { id: true, name: true, domain: true, suspended: true },
            });

            if (!source) {
                return ResponseUtil.error(res, 'Crawl source not found', 404);
            }

            if (source.suspended) {
                return ResponseUtil.error(
                    res,
                    'Crawl source is suspended',
                    400,
                );
            }

            if (!config.crawlerService.baseUrl) {
                return ResponseUtil.error(
                    res,
                    'Crawler service is not configured',
                    503,
                );
            }

            const result = await CrawlerService.triggerCrawl(sourceId, {
                overrideUrls,
            });

            return ResponseUtil.success(
                res,
                {
                    cycleId: result.cycle_id,
                    sourceId: result.source_id,
                    taskId: result.task_id,
                    triggeredBy: result.triggered_by,
                    status: result.status,
                    source: {
                        id: source.id,
                        name: source.name,
                        domain: source.domain,
                    },
                },
                201,
            );
        }
        catch (error) {
            logger.error('Admin trigger crawl error', { error, sourceId });
            return ResponseUtil.error(res, 'Failed to trigger crawl', 500);
        }
    }

    /**
     * POST /api/v1/admin-dashboard/crawl/trigger-all
     * Trigger a general crawl across all eligible sources.
     */
    static async triggerGeneralCrawl(_req: ServiceAuthRequest, res: Response) {
        try {
            if (!config.crawlerService.baseUrl) {
                return ResponseUtil.error(
                    res,
                    'Crawler service is not configured',
                    503,
                );
            }

            const result = await CrawlerService.triggerGeneralCrawl();

            return ResponseUtil.success(
                res,
                {
                    dispatched: result.dispatched,
                    cycles: result.cycles.map((c) => ({
                        cycleId: c.cycle_id,
                        sourceId: c.source_id,
                        taskId: c.task_id,
                        triggeredBy: c.triggered_by,
                        status: c.status,
                    })),
                },
                201,
            );
        }
        catch (error) {
            logger.error('Admin trigger general crawl error', { error });
            return ResponseUtil.error(
                res,
                'Failed to trigger general crawl',
                500,
            );
        }
    }
}
