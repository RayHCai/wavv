import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { DocumentStatus } from '@prisma/client';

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
            const document = await prisma.document.create({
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
                    status: 'UPLOADED', // Set initial status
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

            logger.info(`Document created successfully: ${document.id}`, {
                documentId: document.id,
                filename: document.filename,
                uploadedBy: document.uploadedBy,
                organizationId: document.organizationId,
                sharepointSiteId: params.sharepointSiteId,
            });

            return document;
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
                    status: 'READY', // Mark as ready when OCR complete
                    updatedAt: new Date(),
                },
            });

            logger.info(`Document OCR S3 key updated successfully: ${key}`, {
                documentId: document.id,
                ocrS3Key,
                status: 'READY',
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
}

export const documentService = new DocumentService();
