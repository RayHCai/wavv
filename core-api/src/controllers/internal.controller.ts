import { Request, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { s3Service } from '@/services/s3.service';
import { logger } from '@/utils/logger';
import { generateS3Key } from '@/utils/s3-keys';
import { ResponseUtil } from '@/utils/response';
import { ErrorCode } from '@/types';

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
                return ResponseUtil.success(res, null);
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

                return ResponseUtil.success(res, null);
            }

            logger.info('Idempotency token found', {
                token,
                operationType: idempotencyToken.operationType,
            });

            return ResponseUtil.success(res, {
                result: idempotencyToken.result,
                operationType: idempotencyToken.operationType,
                createdAt: idempotencyToken.createdAt,
            });
        }
        catch (error) {
            logger.error('Error retrieving idempotency token', {
                error,
                token: req.params.token,
            });

            return ResponseUtil.error(
                res,
                'Failed to retrieve idempotency token',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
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
                return ResponseUtil.error(
                    res,
                    'Missing required fields: token, operationType',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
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

            return ResponseUtil.success(res, {
                id: idempotencyToken.id,
                token: idempotencyToken.token,
                expiresAt: idempotencyToken.expiresAt,
            });
        }
        catch (error) {
            logger.error('Error storing idempotency token', {
                error,
                token: req.body.token,
            });

            return ResponseUtil.error(
                res,
                'Failed to store idempotency token',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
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
                // Check if document with the same fileHash already exists for this org + site
                if (req.body.fileHash) {
                    const existingDocument = await tx.document.findFirst({
                        where: {
                            fileHash: req.body.fileHash,
                            organizationId: req.body.organizationId,
                            originalName: req.body.originalName,
                            sharepointSiteId: req.body.sharepointSiteId,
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
                            s3Key: existingDocument.s3Key,
                            isExisting: true,
                        };
                    }
                }

                // 1. Create document without s3Key (generated after using document ID)
                const document = await tx.document.create({
                    data: {
                        filename: req.body.originalName,
                        originalName: req.body.originalName,
                        filesize: req.body.filesize,
                        mimeType: req.body.mimeType,
                        fileHash: req.body.fileHash,
                        sharepointSiteId: req.body.sharepointSiteId,
                        metadata: req.body.metadata,
                        organizationId: req.body.organizationId,
                        source: req.body.source,
                        status: 'UPLOADING',
                        versionGroupId: crypto.randomUUID(),
                    },
                });

                // 2. Generate S3 key using document ID
                const s3Key = generateS3Key({
                    source: req.body.source,
                    documentId: document.id,
                    organizationId: req.body.organizationId,
                    filename: req.body.originalName,
                });

                // 3. Update document with generated S3 key
                await tx.document.update({
                    where: { id: document.id },
                    data: { s3Key },
                });

                // 4. Create job linked to document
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
                    s3Key,
                });

                return {
                    documentId: document.id,
                    jobId: job.id,
                    s3Key,
                    isExisting: false,
                };
            });

            const data: Record<string, any> = {
                documentId: result.documentId,
                jobId: result.jobId,
                s3Key: result.s3Key,
            };
            if (result.isExisting) {
                data.message = 'Document already exists with this fileHash';
                data.isExisting = true;
            }

            return ResponseUtil.success(res, data);
        }
        catch (error) {
            logger.error('Atomic document-job creation failed', { error });

            return ResponseUtil.error(
                res,
                'Failed to create document and job atomically',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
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
                return ResponseUtil.error(
                    res,
                    'Missing required fields: key, contentType',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const uploadUrl = await s3Service.getSignedUploadUrl({
                key,
                contentType,
            });

            return ResponseUtil.success(res, { uploadUrl, key });
        }
        catch (error) {
            logger.error('Failed to generate signed upload URL', {
                error,
                key: req.body.key,
            });

            return ResponseUtil.error(
                res,
                'Failed to generate signed upload URL',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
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
                return ResponseUtil.error(
                    res,
                    'Missing required field: key',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            const downloadUrl = await s3Service.getSignedDownloadUrl({ key });

            return ResponseUtil.success(res, { downloadUrl });
        }
        catch (error) {
            logger.error('Failed to generate signed download URL', {
                error,
                key: req.body.key,
            });

            return ResponseUtil.error(
                res,
                'Failed to generate signed download URL',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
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
                return ResponseUtil.error(
                    res,
                    'Missing required field: keys (non-empty array of strings)',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            await s3Service.deleteFiles(keys);

            return ResponseUtil.success(res, { deleted: keys.length });
        }
        catch (error) {
            logger.error('Failed to batch delete S3 objects', {
                error,
                count: req.body.keys?.length,
            });

            return ResponseUtil.error(
                res,
                'Failed to batch delete S3 objects',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }

    /**
     * Get all documents for a SharePoint site (for sync dedup).
     * GET /api/v1/internal/documents/by-sharepoint-site/:sharepointSiteId
     */
    static async getDocumentsBySharepointSite(req: Request, res: Response) {
        try {
            const { sharepointSiteId } = req.params;

            const documents = await prisma.document.findMany({
                where: {
                    sharepointSiteId,
                    deletedAt: null,
                },
                select: {
                    id: true,
                    originalName: true,
                    s3Key: true,
                    fileHash: true,
                    metadata: true,
                    status: true,
                },
            });

            return ResponseUtil.success(res, documents);
        }
        catch (error) {
            logger.error('Error fetching documents by SharePoint site', {
                error,
                sharepointSiteId: req.params.sharepointSiteId,
            });

            return ResponseUtil.error(
                res,
                'Failed to fetch documents by SharePoint site',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }
}
