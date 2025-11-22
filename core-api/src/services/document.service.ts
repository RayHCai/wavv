import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { DocumentStatus, DocumentType } from '@prisma/client';

export interface CreateDocumentParams {
    filename: string;
    originalName: string;
    filesize: number;
    mimeType: string;
    fileHash: string;
    s3Key: string;
    s3Bucket: string;
    s3Region?: string;
    s3Url?: string;
    uploadedBy: string;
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
                    s3Url: params.s3Url,
                    uploadedBy: params.uploadedBy,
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
                },
            });

            logger.info(`Document created successfully: ${document.id}`, {
                documentId: document.id,
                filename: document.filename,
                uploadedBy: document.uploadedBy,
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
}

export const documentService = new DocumentService();
