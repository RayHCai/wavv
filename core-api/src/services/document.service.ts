import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { s3Service } from '@/services/s3.service';
import { SQSService } from '@/services/sqs.service';
import { config } from '@/config/env';
import { DocumentStatus, DocumentSource } from '@prisma/client';

/**
 * Maximum number of retry attempts for transient failures
 */

export interface CreateDocumentParams {
    filename: string;
    originalName: string;
    filesize: bigint;
    mimeType: string;
    fileHash: string;
    s3Key?: string;
    createdById?: string;
    organizationId?: string;
    sharepointSiteId?: string;
    metadata?: Record<string, any>;
    upsertOnHash?: boolean;
    source: DocumentSource;
    ownerType?: 'USER' | 'WAVV';
    // Versioning (optional — omit for brand-new documents)
    versionGroupId?: string;
    version?: number;
    previousVersionId?: string;
}

export class DocumentService {
    /**
     * Search documents within an organization by name (case-insensitive partial match).
     * Returns only READY documents by default.
     */
    static async searchDocuments(
        organizationId: string,
        query: string,
        options: {
            limit?: number;
            offset?: number;
            statusFilter?: DocumentStatus[];
        } = {},
    ) {
        const {
            limit = 20,
            offset = 0,
            statusFilter = [DocumentStatus.READY],
        } = options;
        try {
            const documents = await prisma.document.findMany({
                where: {
                    organizationId,
                    deletedAt: null,
                    status: { in: statusFilter },
                    OR: [
                        {
                            originalName: {
                                contains: query,
                                mode: 'insensitive',
                            },
                        },
                        { filename: { contains: query, mode: 'insensitive' } },
                    ],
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
                },
                orderBy: { createdAt: 'desc' },
                take: limit,
                skip: offset,
            });
            return documents;
        }
        catch (error) {
            logger.error('Error searching documents', {
                error,
                organizationId,
                query,
            });
            throw error;
        }
    }

    static async findDocumentByFilename(filename: string, userId: string) {
        try {
            const document = await prisma.document.findFirst({
                where: {
                    filename,
                    createdById: userId,
                    deletedAt: null,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return document;
        }
        catch (error) {
            logger.error('Error finding document by filename', {
                error,
                filename,
                userId,
            });
            throw error;
        }
    }

    static async findDocumentById(id: string) {
        try {
            const document = await prisma.document.findFirst({
                where: {
                    id,
                    deletedAt: null,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteId: true,
                        },
                    },
                },
            });

            return document;
        }
        catch (error) {
            logger.error('Error finding document by ID', {
                error,
                id,
            });
            throw error;
        }
    }

    static async findDocumentsBySiteIds(siteIds: string[]) {
        return prisma.document.findMany({
            where: {
                sharepointSiteId: { in: siteIds },
                deletedAt: null,
                status: { not: 'DELETING' },
            },
            select: {
                id: true,
                s3Key: true,
                ocrS3Key: true,
                organizationId: true,
            },
        });
    }

    static async findDocumentByKey(s3Key: string) {
        try {
            const document = await prisma.document.findFirst({
                where: {
                    s3Key,
                    deletedAt: null,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                },
            });

            return document;
        }
        catch (error) {
            logger.error('Error finding document by S3 key', {
                error,
                s3Key,
            });
            throw error;
        }
    }

    static async findDocumentByOcrS3Key(ocrS3Key: string) {
        try {
            const document = await prisma.document.findFirst({
                where: {
                    ocrS3Key,
                    deletedAt: null,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                },
            });

            return document;
        }
        catch (error) {
            logger.error('Error finding document by OCR S3 key', {
                error,
                ocrS3Key,
            });
            throw error;
        }
    }

    static async createDocument(params: CreateDocumentParams) {
        try {
            let document;
            let wasExisting = false;

            if (params.upsertOnHash) {
                // Try to find existing document with same hash in this organization
                const existingDoc = await prisma.document.findFirst({
                    where: {
                        fileHash: params.fileHash,
                        organizationId: params.organizationId,
                        deletedAt: null,
                    },
                    include: {
                        createdBy: params.createdById
                            ? {
                                select: {
                                    id: true,
                                    email: true,
                                },
                            }
                            : false,
                        organization: true,
                        sharepointSite: true,
                    },
                });

                if (existingDoc) {
                    logger.info(
                        'Document with same hash exists - returning existing',
                        {
                            existingDocId: existingDoc.id,
                            fileHash: params.fileHash.substring(0, 16),
                        },
                    );

                    document = existingDoc;
                    wasExisting = true;
                }
                else {
                    try {
                        document = await prisma.document.create(
                            DocumentService.buildCreateData(params),
                        );
                    }
                    catch (error: any) {
                        // Handle race condition — compound unique [organizationId, fileHash]
                        if (
                            error.code === 'P2002' &&
                            error.meta?.target?.includes('fileHash')
                        ) {
                            const raceDoc = await prisma.document.findFirst({
                                where: {
                                    fileHash: params.fileHash,
                                    organizationId: params.organizationId,
                                },
                                include: {
                                    createdBy: params.createdById
                                        ? {
                                            select: {
                                                id: true,
                                                email: true,
                                            },
                                        }
                                        : false,
                                    organization: true,
                                    sharepointSite: true,
                                },
                            });

                            if (raceDoc) {
                                logger.info(
                                    'Document created by concurrent request',
                                    {
                                        documentId: raceDoc.id,
                                    },
                                );
                                document = raceDoc;
                                wasExisting = true;
                            }
                            else {
                                throw error;
                            }
                        }
                        else {
                            throw error;
                        }
                    }
                }
            }
            else {
                document = await prisma.document.create(
                    DocumentService.buildCreateData(params),
                );
            }

            logger.info(`Document created successfully: ${document.id}`, {
                documentId: document.id,
                filename: document.filename,
                createdById: document.createdById,
                organizationId: document.organizationId,
                sharepointSiteId: params.sharepointSiteId,
                wasExisting,
            });

            return { document, wasExisting };
        }
        catch (error) {
            logger.error('Error creating document', {
                error,
                params: {
                    ...params,
                    metadata: params.metadata ? '[REDACTED]' : undefined,
                },
            });
            throw error;
        }
    }

    static async updateDocumentOcrS3Key(key: string, ocrS3Key: string) {
        try {
            const document = await prisma.document.update({
                where: {
                    s3Key: key,
                },
                data: {
                    ocrS3Key,
                    updatedAt: new Date(),
                },
            });

            logger.info(`Document OCR S3 key updated successfully: ${key}`, {
                documentId: document.id,
                ocrS3Key,
            });

            return document;
        }
        catch (error) {
            logger.error('Error updating document OCR S3 key', {
                error,
                key,
                ocrS3Key,
            });
            throw error;
        }
    }

    static async updateDocumentS3Key(documentId: string, s3Key: string) {
        try {
            const document = await prisma.document.update({
                where: { id: documentId },
                data: {
                    s3Key,
                    updatedAt: new Date(),
                },
            });

            logger.info('Document S3 key updated', {
                documentId,
                s3Key,
            });

            return document;
        }
        catch (error) {
            logger.error('Error updating document S3 key', {
                error,
                documentId,
                s3Key,
            });
            throw error;
        }
    }

    static async findTaxLibraryDocumentsByOrganizationId(
        organizationId: string,
    ) {
        try {
            const documents = await prisma.document.findMany({
                where: {
                    organizationId,
                    source: DocumentSource.TAX_LIBRARY,
                    deletedAt: null,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteId: true,
                            siteName: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return documents;
        }
        catch (error) {
            logger.error(
                'Error finding tax library documents by organization ID',
                {
                    error,
                    organizationId,
                },
            );
            throw error;
        }
    }

    static async findDocumentsByOrganizationId(organizationId: string) {
        try {
            const documents = await prisma.document.findMany({
                where: {
                    organizationId,
                    deletedAt: null,
                },
                include: {
                    createdBy: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                    sharepointSite: {
                        select: {
                            id: true,
                            siteId: true,
                            siteName: true,
                        },
                    },
                },
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return documents;
        }
        catch (error) {
            logger.error('Error finding documents by organization ID', {
                error,
                organizationId,
            });
            throw error;
        }
    }

    /**
     * Paginated document listing with server-side filtering and status counts.
     */
    static async findDocumentsByOrganizationIdPaginated(
        organizationId: string,
        options: {
            page?: number;
            limit?: number;
            status?: string;
            search?: string;
            source?: string;
            type?: string;
            sortBy?: string;
            sortOrder?: 'asc' | 'desc';
        } = {},
    ) {
        const {
            page = 1,
            limit = 50,
            status,
            search,
            source,
            type,
            sortBy = 'createdAt',
            sortOrder = 'desc',
        } = options;

        const skip = (page - 1) * limit;

        try {
            // Build where clause for the filtered query
            const baseWhere: any = {
                organizationId,
                deletedAt: null,
            };

            // Status filter
            if (status && status !== 'all') {
                if (status === 'ready') {
                    baseWhere.status = DocumentStatus.READY;
                }
                else if (status === 'processing') {
                    baseWhere.status = {
                        in: [
                            DocumentStatus.UPLOADING,
                            DocumentStatus.PROCESSING,
                            DocumentStatus.EMBEDDING,
                        ],
                    };
                }
                else if (status === 'failed') {
                    baseWhere.status = {
                        in: [
                            DocumentStatus.FAILED,
                            'FAILED_CORRUPTED' as any,
                            'FAILED_UNSUPPORTED' as any,
                            'FAILED_TOO_LARGE' as any,
                            'FAILED_PROCESSING' as any,
                            'FAILED_EMBEDDING' as any,
                        ],
                    };
                }
            }

            // Source filter
            if (source) {
                baseWhere.source = source as DocumentSource;
            }

            // Type (mimeType) filter
            if (type) {
                const mimeTypeMap: Record<string, string[]> = {
                    pdf: ['application/pdf'],
                    docx: [
                        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                        'application/msword',
                    ],
                    xlsx: [
                        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                        'application/vnd.ms-excel',
                    ],
                    csv: ['text/csv'],
                };
                const mimeTypes = mimeTypeMap[type.toLowerCase()];
                if (mimeTypes) {
                    baseWhere.mimeType = { in: mimeTypes };
                }
            }

            // Search filter
            if (search) {
                baseWhere.OR = [
                    { originalName: { contains: search, mode: 'insensitive' } },
                    { filename: { contains: search, mode: 'insensitive' } },
                ];
            }

            // Build orderBy
            const validSortFields = ['createdAt', 'originalName', 'filesize'];
            const orderByField = validSortFields.includes(sortBy)
                ? sortBy
                : 'createdAt';

            // Run count + data queries in parallel
            const [documents, total, statusCounts] = await Promise.all([
                prisma.document.findMany({
                    where: baseWhere,
                    include: {
                        createdBy: {
                            select: { id: true, email: true },
                        },
                        sharepointSite: {
                            select: { id: true, siteId: true, siteName: true },
                        },
                    },
                    orderBy: { [orderByField]: sortOrder },
                    skip,
                    take: limit,
                }),
                prisma.document.count({ where: baseWhere }),
                // Get status counts for the entire org (ignoring current filters)
                prisma.document.groupBy({
                    by: ['status'],
                    where: {
                        organizationId,
                        deletedAt: null,
                        // Apply search filter to counts too so they stay contextual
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
                    _count: { id: true },
                }),
            ]);

            // Aggregate status counts into categories
            const counts = { all: 0, ready: 0, processing: 0, failed: 0 };
            for (const row of statusCounts) {
                const c = row._count.id;
                counts.all += c;
                if (row.status === 'READY') {
                    counts.ready += c;
                }
                else if (
                    ['UPLOADING', 'PROCESSING', 'EMBEDDING'].includes(
                        row.status,
                    )
                ) {
                    counts.processing += c;
                }
                else if (row.status.startsWith('FAILED')) {
                    counts.failed += c;
                }
            }

            return {
                documents,
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                statusCounts: counts,
            };
        }
        catch (error) {
            logger.error(
                'Error finding paginated documents by organization ID',
                { error, organizationId },
            );
            throw error;
        }
    }

    /**
     * Update document status
     */
    static async updateDocumentStatus(
        documentId: string,
        status: DocumentStatus,
    ) {
        try {
            const document = await prisma.document.update({
                where: { id: documentId },
                data: { status },
            });

            logger.info(`Document status updated: ${documentId}`, {
                documentId,
                status,
            });

            return document;
        }
        catch (error) {
            logger.error('Error updating document status', {
                error,
                documentId,
                status,
            });
            throw error;
        }
    }

    /**
     * Mark document for deletion (sets status to DELETING)
     */
    static async deleteDocument(documentId: string) {
        try {
            return await prisma.$transaction(async (tx) => {
                const document = await tx.document.findFirst({
                    where: {
                        id: documentId,
                        deletedAt: null,
                    },
                });

                if (!document) {
                    logger.info(
                        'Document not found or already deleted (idempotent)',
                        { documentId },
                    );
                    return null;
                }

                if (document.status === 'DELETED') {
                    logger.info('Document already deleted (idempotent)', {
                        documentId,
                    });
                    return document;
                }

                const deletingDoc = await tx.document.update({
                    where: { id: documentId },
                    data: {
                        status: 'DELETING',
                        updatedAt: new Date(),
                    },
                });

                logger.info('Document marked for deletion', {
                    documentId,
                    previousStatus: document.status,
                });

                return deletingDoc;
            });
        }
        catch (error) {
            logger.error('Error marking document for deletion', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Mark document as fully deleted
     */
    static async markDocumentDeleted(documentId: string) {
        try {
            const document = await prisma.document.update({
                where: { id: documentId },
                data: {
                    status: 'DELETED',
                    deletedAt: new Date(),
                    updatedAt: new Date(),
                },
            });

            logger.info('Document marked as deleted', { documentId });

            return document;
        }
        catch (error) {
            logger.error('Error marking document as deleted', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Mark a document as failed
     */
    static async markDocumentFailed(
        documentId: string,
        failureInfo?: {
            failureReason?: string;
            failureMessage?: string;
            failureDetails?: Record<string, unknown>;
        },
    ) {
        try {
            const document = await prisma.document.update({
                where: { id: documentId },
                data: {
                    status: 'FAILED',
                    ...(failureInfo?.failureReason && {
                        failureReason: failureInfo.failureReason,
                    }),
                    ...(failureInfo?.failureMessage && {
                        failureMessage: failureInfo.failureMessage,
                    }),
                    ...(failureInfo?.failureDetails && {
                        failureDetails: failureInfo.failureDetails as any,
                    }),
                    updatedAt: new Date(),
                },
            });

            logger.error('Document marked as failed', {
                documentId,
                failureReason: failureInfo?.failureReason,
            });

            return document;
        }
        catch (error) {
            logger.error('Error marking document as failed', {
                error,
                documentId,
            });
            throw error;
        }
    }

    static readonly MAX_DOCUMENT_RETRIES = 3;

    /**
     * Check if a document can be retried based on its status and retry count
     */
    static async canRetryDocument(documentId: string): Promise<boolean> {
        try {
            const document = await prisma.document.findUnique({
                where: { id: documentId },
                select: {
                    id: true,
                    status: true,
                    retryCount: true,
                },
            });

            if (!document) {
                logger.warn('Document not found for retry check', {
                    documentId,
                });
                return false;
            }

            const canRetry =
                document.status === 'FAILED' &&
                document.retryCount < DocumentService.MAX_DOCUMENT_RETRIES;

            logger.info('Document retry check', {
                documentId,
                status: document.status,
                retryCount: document.retryCount,
                canRetry,
            });

            return canRetry;
        }
        catch (error) {
            logger.error('Error checking if document can be retried', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Increment the retry count for a document
     */
    static async incrementRetryCount(documentId: string) {
        try {
            const document = await prisma.document.update({
                where: { id: documentId },
                data: {
                    retryCount: { increment: 1 },
                    updatedAt: new Date(),
                },
            });

            logger.info('Document retry count incremented', {
                documentId,
                retryCount: document.retryCount,
            });

            return document;
        }
        catch (error) {
            logger.error('Error incrementing document retry count', {
                error,
                documentId,
            });
            throw error;
        }
    }

    /**
     * Build the Prisma `create` argument for a new Document.
     * Used by both the upsert-on-hash branch and the normal-create branch.
     */
    private static buildCreateData(params: CreateDocumentParams) {
        return {
            data: {
                filename: params.filename,
                originalName: params.originalName,
                filesize: params.filesize,
                mimeType: params.mimeType,
                fileHash: params.fileHash,
                s3Key: params.s3Key,
                createdById: params.createdById,
                organizationId: params.organizationId,
                sharepointSiteId: params.sharepointSiteId,
                metadata: params.metadata,
                source: params.source,
                status: 'UPLOADING' as const,
                versionGroupId: params.versionGroupId ?? crypto.randomUUID(),
                version: params.version ?? 1,
                ...(params.previousVersionId && {
                    previousVersionId: params.previousVersionId,
                }),
                ...(params.ownerType && {
                    ownerType: params.ownerType,
                }),
            },
            include: {
                createdBy: params.createdById
                    ? {
                        select: {
                            id: true,
                            email: true,
                        },
                    }
                    : false,
                organization: true,
                sharepointSite: true,
            },
        };
    }

    /**
     * Initiate deletion of a document: set DELETING status, remove S3 files,
     * and publish an SQS message for Weaviate cleanup.
     *
     * Returns `{ alreadyDeleted: true }` when no action was needed (document
     * not found, already DELETING, or already soft-deleted).
     */
    static async initiateDelete(
        documentId: string,
    ): Promise<{ alreadyDeleted: boolean }> {
        // 1. Find document
        const document = await DocumentService.findDocumentById(documentId);

        // 2. If not found or already fully deleted, nothing to do
        if (!document) {
            return { alreadyDeleted: true };
        }

        if (document.status === 'DELETED' || document.deletedAt) {
            return { alreadyDeleted: true };
        }

        // 3. Set DELETING status via existing helper (runs in transaction)
        //    (idempotent — safe to call even if already DELETING)
        const deletingDoc = await DocumentService.deleteDocument(documentId);

        if (!deletingDoc) {
            return { alreadyDeleted: true };
        }

        // 4. Delete S3 files (non-blocking — failures are logged but don't throw)
        const s3Deletions: Promise<void>[] = [];

        if (document.s3Key) {
            s3Deletions.push(
                s3Service.deleteFile(document.s3Key).catch((error) => {
                    logger.error('Failed to delete original S3 file', {
                        error,
                        s3Key: document.s3Key,
                        documentId,
                    });
                }),
            );
        }

        if (document.ocrS3Key) {
            s3Deletions.push(
                s3Service.deleteFile(document.ocrS3Key).catch((error) => {
                    logger.error('Failed to delete OCR S3 file', {
                        error,
                        ocrS3Key: document.ocrS3Key,
                        documentId,
                    });
                }),
            );
        }

        await Promise.all(s3Deletions);

        // 5. Publish deletion message to SQS for Weaviate cleanup
        await SQSService.publishMessage({
            messageType: 'delete-document',
            data: {
                documentId: document.id,
                organizationId: document.organizationId,
                s3Key: document.s3Key,
                ocrS3Key: document.ocrS3Key,
            },
            queueUrl: config.aws.sqs.deletionQueueUrl,
            messageGroupId: document.id,
        });

        logger.info('Document deletion initiated successfully', {
            documentId,
            organizationId: document.organizationId,
            hadS3File: !!document.s3Key,
            hadOcrFile: !!document.ocrS3Key,
        });

        // 6. Return success
        return { alreadyDeleted: false };
    }
}
