import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { DocumentStatus, DocumentType } from '@prisma/client';

export interface CreateDocumentParams {
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    fileHash: string;
    s3Key?: string;
    s3Bucket?: string;
    s3Region?: string;
    uploadedBy: string;
    sharepointSiteId?: string;
    status?: DocumentStatus;
    documentType?: DocumentType;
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
                    sharepointSiteId: params.sharepointSiteId,
                    status: params.status,
                    documentType: params.documentType,
                    metadata: params.metadata,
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

            logger.info(`Document created successfully: ${document.id}`, {
                documentId: document.id,
                filename: document.filename,
                uploadedBy: document.uploadedBy,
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

    static async updateDocumentStatus(key: string, status: DocumentStatus) {
        try {
            const document = await prisma.document.update({
                where: {
                    s3Key: key,
                },
                data: {
                    status,
                    updatedAt: new Date(),
                },
            });

            logger.info(
                `Document status updated successfully: ${key} to ${status}`,
                {
                    documentId: document.id,
                    status,
                },
            );

            return document;
        }
        catch (error) {
            logger.error('Error updating document status', {
                error,
                key,
                status,
            });
            throw error;
        }
    }

    static async updateDocumentExtractedText(
        key: string,
        extractedText: string,
    ) {
        try {
            const document = await prisma.document.update({
                where: {
                    s3Key: key,
                },
                data: {
                    extractedJson: extractedText,
                    updatedAt: new Date(),
                },
            });

            logger.info(
                `Document extracted text updated successfully: ${key}`,
                {
                    documentId: document.id,
                },
            );

            return document;
        }
        catch (error) {
            logger.error('Error updating document extracted text', {
                error,
                key,
            });
            throw error;
        }
    }
}

export const documentService = new DocumentService();
