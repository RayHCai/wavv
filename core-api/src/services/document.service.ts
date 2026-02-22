import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { DocumentStatus, DocumentSource } from '@prisma/client';

/**
 * Failure status constants for document processing
 */
export const FAILURE_STATUSES = {
    FAILED_CORRUPTED: 'FAILED_CORRUPTED' as const,
    FAILED_UNSUPPORTED: 'FAILED_UNSUPPORTED' as const,
    FAILED_TOO_LARGE: 'FAILED_TOO_LARGE' as const,
    FAILED_PROCESSING: 'FAILED_PROCESSING' as const,
    FAILED_EMBEDDING: 'FAILED_EMBEDDING' as const,
} as const;

/**
 * Permanent failure statuses that should not be retried
 */
export const PERMANENT_FAILURE_STATUSES: DocumentStatus[] = [
    'FAILED_CORRUPTED',
    'FAILED_UNSUPPORTED',
    'FAILED_TOO_LARGE',
];

/**
 * Maximum number of retry attempts for transient failures
 */
export const MAX_RETRY_ATTEMPTS = 3;

export interface MarkDocumentFailedParams {
    failureStatus: DocumentStatus;
    failureReason: string;
    failureMessage: string;
    failureDetails?: Record<string, any>;
}

export interface CreateDocumentParams {
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    fileHash: string;
    s3Key?: string;
    s3Bucket?: string;
    s3Region?: string;
    uploadedBy?: string;
    organizationId?: string;
    sharepointSiteId?: string;
    metadata?: Record<string, any>;
    upsertOnHash?: boolean; // If true, return existing document with same fileHash instead of creating duplicate
    source?: DocumentSource; // Where the document originated from
}

export class DocumentService {
    static async findDocumentByFilename(filename: string, userId: string) {
        try {
            const document = await prisma.document.findFirst({
                where: {
                    filename,
                    uploadedBy: userId,
                    deletedAt: null,
                },
                include: {
                    uploadedByUser: {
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
                    uploadedByUser: {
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

    static async findDocumentByKey(s3Key: string) {
        try {
            const document = await prisma.document.findFirst({
                where: {
                    s3Key,
                    deletedAt: null,
                },
                include: {
                    uploadedByUser: {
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
                    uploadedByUser: {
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
                        uploadedByUser: params.uploadedBy
                            ? {
                                select: {
                                    id: true,
                                    email: true,
                                },
                            }
                            : false,
                        organization: params.organizationId ? true : false,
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
                    // No existing document - create new one
                    try {
                        document = await prisma.document.create({
                            data: {
                                filename: params.filename,
                                originalName: params.originalName,
                                filesize: params.filesize,
                                mimeType: params.mimeType,
                                fileHash: params.fileHash,
                                s3Key: params.s3Key,
                                s3Bucket: params.s3Bucket,
                                s3Region: params.s3Region,
                                uploadedBy: params.uploadedBy,
                                organizationId: params.organizationId,
                                sharepointSiteId: params.sharepointSiteId,
                                metadata: params.metadata,
                                source: params.source,
                                status: 'UPLOADING',
                            },
                            include: {
                                uploadedByUser: params.uploadedBy
                                    ? {
                                        select: {
                                            id: true,
                                            email: true,
                                        },
                                    }
                                    : false,
                                organization: params.organizationId
                                    ? true
                                    : false,
                                sharepointSite: true,
                            },
                        });
                    }
                    catch (error: any) {
                        // Handle race condition - another process created it
                        if (
                            error.code === 'P2002' &&
                            error.meta?.target?.includes('fileHash')
                        ) {
                            const raceDoc = await prisma.document.findUnique({
                                where: { fileHash: params.fileHash },
                                include: {
                                    uploadedByUser: params.uploadedBy
                                        ? {
                                            select: {
                                                id: true,
                                                email: true,
                                            },
                                        }
                                        : false,
                                    organization: params.organizationId
                                        ? true
                                        : false,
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
                // Original behavior - just create
                document = await prisma.document.create({
                    data: {
                        filename: params.filename,
                        originalName: params.originalName,
                        filesize: params.filesize,
                        mimeType: params.mimeType,
                        fileHash: params.fileHash,
                        s3Key: params.s3Key,
                        s3Bucket: params.s3Bucket,
                        s3Region: params.s3Region,
                        uploadedBy: params.uploadedBy,
                        organizationId: params.organizationId,
                        sharepointSiteId: params.sharepointSiteId,
                        metadata: params.metadata,
                        source: params.source,
                        status: 'UPLOADING',
                    },
                    include: {
                        uploadedByUser: params.uploadedBy
                            ? {
                                select: {
                                    id: true,
                                    email: true,
                                },
                            }
                            : false,
                        organization: params.organizationId ? true : false,
                        sharepointSite: true,
                    },
                });
            }

            logger.info(`Document created successfully: ${document.id}`, {
                documentId: document.id,
                filename: document.filename,
                uploadedBy: document.uploadedBy,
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
                    // Don't log potentially sensitive metadata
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

    static async findDocumentsByOrganizationId(organizationId: string) {
        try {
            const documents = await prisma.document.findMany({
                where: {
                    organizationId,
                    deletedAt: null,
                },
                include: {
                    uploadedByUser: {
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
     * Bulk update document statuses
     */
    static async bulkUpdateDocumentStatus(
        documentIds: string[],
        status: DocumentStatus,
    ) {
        try {
            const result = await prisma.document.updateMany({
                where: {
                    id: { in: documentIds },
                },
                data: { status },
            });

            logger.info('Bulk document status update', {
                count: result.count,
                status,
            });

            return result;
        }
        catch (error) {
            logger.error('Error bulk updating document status', {
                error,
                documentIds,
                status,
            });
            throw error;
        }
    }

    /**
     * Mark document for deletion (sets status to DELETING)
     * Idempotent - returns null if already deleted
     */
    static async deleteDocument(documentId: string) {
        try {
            return await prisma.$transaction(async (tx) => {
                // Check if document exists and not already deleted
                const document = await tx.document.findFirst({
                    where: {
                        id: documentId,
                        deletedAt: null,
                    },
                });

                if (!document) {
                    logger.info(
                        'Document not found or already deleted (idempotent)',
                        {
                            documentId,
                        },
                    );
                    return null;
                }

                // Check if already in deletion state (idempotent guard)
                if (document.status === 'DELETED') {
                    logger.info('Document already deleted (idempotent)', {
                        documentId,
                    });
                    return document;
                }

                // Update to DELETING status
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
     * Mark document as fully deleted (sets status to DELETED and deletedAt)
     * Called by orchestrator after cleanup is complete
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

            logger.info('Document marked as deleted', {
                documentId,
            });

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
     * Get documents with status (now directly from Document model)
     */
    static async findDocumentsByOrganizationIdWithStatus(
        organizationId: string,
    ) {
        try {
            // Status is now directly on document, no join needed
            const documents = await prisma.document.findMany({
                where: {
                    organizationId,
                    deletedAt: null,
                },
                include: {
                    uploadedByUser: {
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
                'Error finding documents by organization ID with status',
                {
                    error,
                    organizationId,
                },
            );

            throw error;
        }
    }

    /**
     * Mark a document as failed with detailed error information
     */
    static async markDocumentFailed(
        documentId: string,
        params: MarkDocumentFailedParams,
    ) {
        try {
            const {
                failureStatus,
                failureReason,
                failureMessage,
                failureDetails,
            } = params;

            // Validate the failure status is actually a failure status
            const validFailureStatuses = [
                'FAILED',
                'FAILED_CORRUPTED',
                'FAILED_UNSUPPORTED',
                'FAILED_TOO_LARGE',
                'FAILED_PROCESSING',
                'FAILED_EMBEDDING',
            ];

            if (!validFailureStatuses.includes(failureStatus)) {
                throw new Error(
                    `Invalid failure status: ${failureStatus}. Must be one of: ${validFailureStatuses.join(', ')}`,
                );
            }

            const document = await prisma.document.update({
                where: { id: documentId },
                data: {
                    status: failureStatus,
                    failureReason,
                    failureMessage,
                    failureDetails: failureDetails ?? undefined,
                    failedAt: new Date(),
                    updatedAt: new Date(),
                },
            });

            logger.error('Document marked as failed', {
                documentId,
                failureStatus,
                failureReason,
                failureMessage,
                retryCount: document.retryCount,
            });

            return document;
        }
        catch (error) {
            logger.error('Error marking document as failed', {
                error,
                documentId,
                params,
            });
            throw error;
        }
    }

    /**
     * Check if a document can be retried based on its status and retry count
     * Returns false for permanent failures (corrupted, unsupported, too large)
     * Returns true for transient failures if retry count is below threshold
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

            // Check if it's a permanent failure
            if (PERMANENT_FAILURE_STATUSES.includes(document.status)) {
                logger.info(
                    'Document has permanent failure status, cannot retry',
                    {
                        documentId,
                        status: document.status,
                    },
                );
                return false;
            }

            // Check if retry count exceeded
            if (document.retryCount >= MAX_RETRY_ATTEMPTS) {
                logger.info('Document retry count exceeded, cannot retry', {
                    documentId,
                    retryCount: document.retryCount,
                    maxRetries: MAX_RETRY_ATTEMPTS,
                });
                return false;
            }

            logger.info('Document can be retried', {
                documentId,
                status: document.status,
                retryCount: document.retryCount,
            });

            return true;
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
     * Used when attempting to reprocess a failed document
     */
    static async incrementRetryCount(documentId: string) {
        try {
            const document = await prisma.document.update({
                where: { id: documentId },
                data: {
                    retryCount: {
                        increment: 1,
                    },
                    updatedAt: new Date(),
                },
            });

            logger.info('Document retry count incremented', {
                documentId,
                newRetryCount: document.retryCount,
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
}

export const documentService = new DocumentService();
