import { Request, Response } from 'express';
import { prisma } from '@/lib/prisma';
import { s3Service } from '@/services/s3.service';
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
                // Check if document with the same fileHash AND s3Key already exists (inside transaction for atomicity)
                // s3Key must also match to handle the case where the same file content exists at different paths
                // (e.g. same file synced from two different SelectedSharePointSite connections)
                if (req.body.fileHash && req.body.s3Key) {
                    const existingDocument = await tx.document.findFirst({
                        where: {
                            fileHash: req.body.fileHash,
                            organizationId: req.body.organizationId,
                            s3Key: req.body.s3Key,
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
                            'Document with fileHash and s3Key already exists, returning existing resources',
                            {
                                documentId: existingDocument.id,
                                jobId: existingJob?.id,
                                fileHash: req.body.fileHash,
                                s3Key: req.body.s3Key,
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
                        jobName: req.body.jobName,
                        description: req.body.description,
                        status: req.body.jobStatus || 'PENDING',
                        triggeredBy: 'system',
                        organizationId: document.organizationId!,
                        parentJobId: req.body.parentJobId,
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

    /**
     * Generate a pre-signed upload URL
     * POST /api/v1/internal/signed-url/upload
     */
    static async getSignedUploadUrl(req: Request, res: Response) {
        try {
            const { key, contentType } = req.body;

            if (!key || !contentType) {
                return res.status(400).json({
                    success: false,
                    error: 'Missing required fields: key, contentType',
                });
            }

            const uploadUrl = await s3Service.getSignedUploadUrl({
                key,
                contentType,
            });

            return res.json({
                success: true,
                data: { uploadUrl, key },
            });
        }
        catch (error) {
            logger.error('Failed to generate signed upload URL', {
                error,
                key: req.body.key,
            });

            return res.status(500).json({
                success: false,
                error: 'Failed to generate signed upload URL',
            });
        }
    }

    /**
     * Generate a pre-signed download URL
     * POST /api/v1/internal/signed-url/download
     */
    static async getSignedDownloadUrl(req: Request, res: Response) {
        try {
            const { key } = req.body;

            if (!key) {
                return res.status(400).json({
                    success: false,
                    error: 'Missing required field: key',
                });
            }

            const downloadUrl = await s3Service.getSignedDownloadUrl({ key });

            return res.json({
                success: true,
                data: { downloadUrl },
            });
        }
        catch (error) {
            logger.error('Failed to generate signed download URL', {
                error,
                key: req.body.key,
            });

            return res.status(500).json({
                success: false,
                error: 'Failed to generate signed download URL',
            });
        }
    }

    /**
     * Delete multiple S3 objects in batch
     * POST /api/v1/internal/signed-url/delete-batch
     */
    static async deleteBatch(req: Request, res: Response) {
        try {
            const { keys } = req.body;

            if (!keys || !Array.isArray(keys) || keys.length === 0) {
                return res.status(400).json({
                    success: false,
                    error: 'Missing required field: keys (non-empty array of strings)',
                });
            }

            await s3Service.deleteFiles(keys);

            return res.json({
                success: true,
                data: { deleted: keys.length },
            });
        }
        catch (error) {
            logger.error('Failed to batch delete S3 objects', {
                error,
                count: req.body.keys?.length,
            });

            return res.status(500).json({
                success: false,
                error: 'Failed to batch delete S3 objects',
            });
        }
    }
}
