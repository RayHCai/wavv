import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { ServiceJobService } from './service-job.service';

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
     * Get documents with computed status from ServiceJobs
     */
    static async findDocumentsByOrganizationIdWithStatus(
        organizationId: string,
    ) {
        try {
            const documents =
                await this.findDocumentsByOrganizationId(organizationId);

            // Get computed status for each document from ServiceJobs
            const documentsWithStatus = await Promise.all(
                documents.map(async (doc) => {
                    const mostRecentJob =
                        await ServiceJobService.getMostRecentJobForDocument(
                            doc.id,
                        );

                    return {
                        ...doc,
                        status: mostRecentJob?.status || 'PENDING',
                    };
                }),
            );

            return documentsWithStatus;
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

    static async archiveDocumentByOcrS3Key(ocrS3Key: string) {
        try {
            // First find the document by ocrS3Key
            const existingDocument = await prisma.document.findFirst({
                where: {
                    ocrS3Key,
                    deletedAt: null,
                },
            });

            if (!existingDocument) {
                throw new Error(
                    `Document not found with OCR S3 key: ${ocrS3Key}`,
                );
            }

            // Soft delete the document
            const document = await prisma.document.update({
                where: {
                    id: existingDocument.id,
                },
                data: {
                    deletedAt: new Date(),
                    updatedAt: new Date(),
                },
                include: {
                    uploadedByUser: {
                        select: {
                            id: true,
                            email: true,
                        },
                    },
                    sharepointSite: true,
                },
            });

            logger.info(
                `Document archived successfully by OCR S3 key: ${ocrS3Key}`,
                {
                    documentId: document.id,
                    sharepointSiteId: document.sharepointSiteId,
                },
            );

            return document;
        }
        catch (error) {
            logger.error('Error archiving document by OCR S3 key', {
                error,
                ocrS3Key,
            });
            throw error;
        }
    }
}

export const documentService = new DocumentService();
