import { Request, Response } from 'express';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export class InternalController {
    /**
     * Check if an idempotency token exists and retrieve its result
     * GET /api/v1/internal/idempotency/:token
     */
    static async getIdempotencyToken(req: Request, res: Response) {
        try {
            const { token } = req.params;

            const idempotencyToken = await prisma.idempotencyToken.findUnique({
                where: { token },
            });

            if (!idempotencyToken) {
                return res.json({
                    success: true,
                    data: null,
                });
            }

            // Check if token has expired
            if (idempotencyToken.expiresAt < new Date()) {
                logger.info('Idempotency token expired', {
                    token,
                    expiresAt: idempotencyToken.expiresAt,
                });

                // Clean up expired token
                await prisma.idempotencyToken.delete({
                    where: { id: idempotencyToken.id },
                });

                return res.json({
                    success: true,
                    data: null,
                });
            }

            logger.info('Idempotency token found', {
                token,
                operationType: idempotencyToken.operationType,
            });

            return res.json({
                success: true,
                data: {
                    result: idempotencyToken.result,
                    operationType: idempotencyToken.operationType,
                    createdAt: idempotencyToken.createdAt,
                },
            });
        }
        catch (error) {
            logger.error('Error retrieving idempotency token', {
                error,
                token: req.params.token,
            });

            return res.status(500).json({
                success: false,
                error: 'Failed to retrieve idempotency token',
            });
        }
    }

    /**
     * Store an idempotency token with its result
     * POST /api/v1/internal/idempotency
     */
    static async storeIdempotencyToken(req: Request, res: Response) {
        try {
            const { token, operationType, resourceId, result, ttlSeconds } =
                req.body;

            if (!token || !operationType) {
                return res.status(400).json({
                    success: false,
                    error: 'Missing required fields: token, operationType',
                });
            }

            // Calculate expiration date
            const expiresAt = new Date(
                Date.now() + (ttlSeconds || 86400) * 1000,
            ); // Default 24 hours

            // Use upsert to handle race conditions where multiple workers try to store the same token
            const idempotencyToken = await prisma.idempotencyToken.upsert({
                where: { token },
                update: {
                    result,
                    expiresAt,
                },
                create: {
                    id: `idp_${Date.now()}_${Math.random().toString(36).substring(7)}`,
                    token,
                    operationType,
                    resourceId: resourceId || '',
                    result,
                    expiresAt,
                },
            });

            logger.info('Idempotency token stored', {
                token,
                operationType,
                expiresAt,
            });

            return res.json({
                success: true,
                data: {
                    id: idempotencyToken.id,
                    token: idempotencyToken.token,
                    expiresAt: idempotencyToken.expiresAt,
                },
            });
        }
        catch (error) {
            logger.error('Error storing idempotency token', {
                error,
                token: req.body.token,
            });

            return res.status(500).json({
                success: false,
                error: 'Failed to store idempotency token',
            });
        }
    }

    /**
     * Create document and job atomically
     * POST /api/v1/internal/documents/create-with-job
     *
     * This endpoint is idempotent - if a document with the same fileHash already exists,
     * it will return the existing document and its most recent job instead of creating duplicates.
     */
    static async createDocumentWithJob(req: Request, res: Response) {
        try {
            const result = await prisma.$transaction(async (tx) => {
                // Check if document with the same fileHash already exists (inside transaction for atomicity)
                if (req.body.fileHash) {
                    const existingDocument = await tx.document.findFirst({
                        where: {
                            fileHash: req.body.fileHash,
                            organizationId: req.body.organizationId,
                        },
                        include: {
                            serviceJobs: {
                                orderBy: {
                                    createdAt: 'desc',
                                },
                                take: 1,
                            },
                        },
                    });

                    if (existingDocument) {
                        const existingJob = existingDocument.serviceJobs[0];

                        logger.info(
                            'Document with fileHash already exists, returning existing resources',
                            {
                                documentId: existingDocument.id,
                                jobId: existingJob?.id,
                                fileHash: req.body.fileHash,
                            },
                        );

                        return {
                            documentId: existingDocument.id,
                            jobId: existingJob?.id || null,
                            isExisting: true,
                        };
                    }
                }

                // 1. Create document
                const document = await tx.document.create({
                    data: {
                        filename: req.body.filename,
                        originalName: req.body.originalName,
                        filesize: req.body.filesize,
                        mimeType: req.body.mimeType,
                        fileHash: req.body.fileHash,
                        s3Key: req.body.s3Key,
                        s3Bucket: req.body.s3Bucket,
                        s3Region: req.body.s3Region,
                        sharepointSiteId: req.body.sharepointSiteId,
                        metadata: req.body.metadata,
                        organizationId: req.body.organizationId,
                        source: req.body.source,
                        status: 'UPLOADING',
                    },
                });

                // 2. Create job linked to document
                const job = await tx.serviceJob.create({
                    data: {
                        taskName: req.body.taskName,
                        description: req.body.description,
                        status: req.body.jobStatus || 'PENDING',
                        triggeredBy: 'system',
                        organizationId: document.organizationId!,
                        parentTaskId: req.body.parentJobId,
                        documentId: document.id,
                        documentStatusPhase: 'UPLOADING',
                    },
                });

                logger.info('Created document and job atomically', {
                    documentId: document.id,
                    jobId: job.id,
                });

                return {
                    documentId: document.id,
                    jobId: job.id,
                    isExisting: false,
                };
            });

            return res.json({
                success: true,
                data: {
                    documentId: result.documentId,
                    jobId: result.jobId,
                },
                ...(result.isExisting && {
                    message: 'Document already exists with this fileHash',
                    isExisting: true,
                }),
            });
        }
        catch (error) {
            logger.error('Atomic document-job creation failed', { error });

            return res.status(500).json({
                success: false,
                error: 'Failed to create document and job atomically',
            });
        }
    }
}
