import { Response } from 'express';
import crypto from 'crypto';

import { DocumentStatus } from '@prisma/client';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';
import { SQSService } from '@/services/sqs.service';
import { prisma } from '@/lib/prisma';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import getFilenameWithoutExtension from '@/utils/getFilenameWithoutExtension';

import { config } from '@/config/env';
import { ServiceAuthRequest } from '@/types';

export class DocumentController {
    static async createDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const {
            filename,
            originalName,
            filesize,
            mimeType,
            fileHash,
            s3Key,
            s3Bucket,
            s3Region,
            sharepointSiteId,
            success,
            metadata,
        } = req.body;

        // Validate required fields
        if (
            !filename ||
            !originalName ||
            filesize === undefined ||
            !mimeType ||
            !fileHash ||
            !sharepointSiteId
        ) {
            ResponseUtil.error(
                res,
                'Missing required fields: filename, originalName, filesize, mimeType, fileHash, sharepointSiteId',
                400,
            );
            return;
        }

        try {
            const sharepointSite =
                await prisma.selectedSharePointSite.findUnique({
                    where: { siteId: sharepointSiteId },
                    select: { organizationId: true, id: true },
                });

            if (!sharepointSite) {
                ResponseUtil.error(res, 'SharePoint site not found', 404);
                return;
            }

            const organizationId = sharepointSite.organizationId;
            logger.info('Using organizationId from SharePoint site', {
                sharepointSiteId,
                organizationId,
            });

            // Check if document with same hash already exists
            const existingDocument =
                await DocumentService.findDocumentByFilename(filename, userId);

            if (existingDocument) {
                ResponseUtil.error(
                    res,
                    'Document with this filename already exists for this user',
                    409,
                );
                return;
            }

            // Create document
            const document = await DocumentService.createDocument({
                filename,
                originalName,
                filesize,
                mimeType,
                fileHash,
                s3Key,
                s3Bucket,
                s3Region,
                uploadedBy: userId,
                sharepointSiteId: sharepointSite.id,
                status: success
                    ? DocumentStatus.PROCESSING
                    : DocumentStatus.FAILED,
                metadata,
            });

            logger.info('Document created via create-document endpoint', {
                documentId: document.id,
                userId,
                hasS3: !!s3Key,
                hasSharePoint: !!sharepointSiteId,
            });

            ResponseUtil.success(res, { document }, 201);
        }
        catch (error) {
            logger.error('Error creating document', { error });
            ResponseUtil.error(res, 'Error creating document', 500);
        }
    }

    static async uploadDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        // Get filenames
        const files = req.body.files as string[];

        if (!files || !Array.isArray(files) || files.length === 0) {
            ResponseUtil.error(res, 'No files provided for upload', 400);
            return;
        }

        // TODO: Fix this with Clerk
        // Get authenticated user ID from JWT
        // const userId = req.user!.id;
        const userId = 'temp-user-id';

        // TODO: Validate filenames (proper MIME types, size limits, etc)

        // Generate pre-signed URLS for each file
        try {
            // !: Consder p-limit if this becomes a performance issue
            const uploadUrls = await Promise.all(
                files.map(async (filename) => {
                    // Check if document already exists with this filename for this user
                    const existingDocument =
                        await DocumentService.findDocumentByFilename(
                            filename,
                            userId,
                        );

                    // If document exists, return existing document info
                    // TODO: Figure out what to do here: versioning, send message to frontend asking to rename, etc
                    if (existingDocument) {
                        logger.info('Document already exists for user', {
                            userId,
                        });

                        // TODO: If we do want to send access to the document, we need to generate pre-signed access URL
                        return {
                            key: existingDocument.s3Key,
                            documentId: existingDocument.id,
                            existing: true,
                        };
                    }

                    // Generate unique key with UUID to prevent duplication
                    const uuid = crypto.randomUUID();

                    const filenameWithoutExtension =
                        getFilenameWithoutExtension(filename);

                    // Create a folder for each document, because we will store OCR and other processed files alongside the original
                    const documentFolder = `${uuid}-${filenameWithoutExtension}`;

                    const key = `uploads/${userId}/${documentFolder}/${filename}`;

                    const url = await s3Service.getSignedUploadUrl({
                        key,
                        contentType: 'application/octet-stream', // Default content type
                    });

                    // Create document record with PENDING status
                    // File details will be updated after successful upload
                    const temporaryHash = crypto
                        .createHash('sha256')
                        .update(`${key}-${Date.now()}`)
                        .digest('hex');

                    const document = await DocumentService.createDocument({
                        filename,
                        originalName: filename,
                        filesize: 0, // Will be updated after upload
                        mimeType: 'application/octet-stream', // Will be updated after upload
                        fileHash: temporaryHash,
                        s3Key: key,
                        s3Bucket: config.aws.s3.bucketName,
                        s3Region: config.aws.region,
                        uploadedBy: userId,
                        status: DocumentStatus.PROCESSING,
                    });

                    return {
                        key,
                        url,
                        documentId: document.id,
                        existing: false,
                    };
                }),
            );

            ResponseUtil.success(res, { uploadUrls });
        }
        catch (_error) {
            ResponseUtil.error(res, 'Error generating upload URLs', 500);
        }
    }

    static async setDocumentProcessing(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        // Get the document key from the request body
        const { key } = req.body;

        if (!key) {
            ResponseUtil.error(res, 'Document key is required', 400);

            return;
        }

        // Check if the document exists in database

        const document = await DocumentService.findDocumentByKey(key);

        if (!document) {
            ResponseUtil.error(res, 'Document not found', 404);

            return;
        }

        if (document.status === DocumentStatus.COMPLETED) {
            ResponseUtil.error(
                res,
                `Cannot set document to PROCESSING from status: ${document.status}`,
                400,
            );

            return;
        }

        try {
            const signedS3Url = await s3Service.getSignedDownloadUrl({
                key,
            });

            // Stop idempotency
            if (document.status !== DocumentStatus.PROCESSING)
                await DocumentService.updateDocumentStatus(key, 'PROCESSING');

            ResponseUtil.success(res, {
                signedS3Url,
            });
        }
        catch (_error) {
            ResponseUtil.error(
                res,
                'Error updating document status to PROCESSING',
                500,
            );
        }
    }

    static async setDocumentComplete(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        // Get the document key from the request body
        const { key } = req.body;

        if (!key) {
            ResponseUtil.error(res, 'Document key is required', 400);

            return;
        }

        // Check if the document exists in database
        const document = await DocumentService.findDocumentByKey(key);

        if (!document) {
            ResponseUtil.error(res, 'Document not found', 404);

            return;
        }

        if (document.status === DocumentStatus.PENDING) {
            ResponseUtil.error(
                res,
                `Cannot set document to COMPLETED from status: ${document.status}`,
                400,
            );

            return;
        }

        try {
            // Get new key for processed document
            const ocrDocumentKey = `${key.replace(/\/[^/]*$/, '/')}PROCESSED/${getFilenameWithoutExtension(document.filename)}_processed.json`;

            const s3Url = await s3Service.getSignedUploadUrl({
                key: ocrDocumentKey,
            });

            // Stop idempotency
            if (document.status !== DocumentStatus.COMPLETED) {
                await DocumentService.updateDocumentStatus(key, 'COMPLETED');

                await DocumentService.updateDocumentOcrS3Key(
                    key,
                    ocrDocumentKey,
                );
            }

            ResponseUtil.success(res, {
                s3Url,
            });
        }
        catch (_error) {
            ResponseUtil.error(
                res,
                'Error updating document status to COMPLETED',
                500,
            );
        }
    }

    static async getDocumentDownloadUrl(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        // Get the document S3 key from the request body
        const { s3Key, expiresIn } = req.body;

        if (!s3Key) {
            ResponseUtil.error(res, 'S3 key is required', 400);
            return;
        }

        try {
            // Check if the document exists in database
            const document = await DocumentService.findDocumentByKey(s3Key);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            // Generate pre-signed download URL
            const downloadUrl = await s3Service.getSignedDownloadUrl({
                key: s3Key,
                expiresIn: expiresIn || 3600, // Default to 1 hour
            });

            ResponseUtil.success(res, {
                signedS3Url: downloadUrl,
                expiresIn: expiresIn || 3600,
                documentId: document.id,
            });
        }
        catch (error) {
            logger.error('Error generating document download URL', {
                error,
                s3Key,
            });
            ResponseUtil.error(
                res,
                'Error generating document download URL',
                500,
            );
        }
    }

    static async getOcrDocumentDownloadUrl(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        // Get the OCR S3 key from the request body
        const { s3Key, expiresIn } = req.body;

        if (!s3Key) {
            ResponseUtil.error(res, 'S3 key is required', 400);
            return;
        }

        try {
            // Find document by OCR S3 key
            const document =
                await DocumentService.findDocumentByOcrS3Key(s3Key);

            if (!document) {
                ResponseUtil.error(
                    res,
                    'Document not found with the provided OCR S3 key',
                    404,
                );
                return;
            }

            // Generate pre-signed download URL for the OCR document
            const downloadUrl = await s3Service.getSignedDownloadUrl({
                key: s3Key,
                expiresIn: expiresIn || 3600, // Default to 1 hour
            });

            ResponseUtil.success(res, {
                signedS3Url: downloadUrl,
                expiresIn: expiresIn || 3600,
                documentId: document.id,
                sharepointSiteId: document.sharepointSiteId,
            });
        }
        catch (error) {
            logger.error('Error generating OCR document download URL', {
                error,
                s3Key,
            });
            ResponseUtil.error(
                res,
                'Error generating OCR document download URL',
                500,
            );
        }
    }

    static async archiveDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        // Get the OCR S3 key from the request body
        const { ocrS3Key } = req.body;

        if (!ocrS3Key) {
            ResponseUtil.error(res, 'OCR S3 key is required', 400);
            return;
        }

        try {
            // Find and archive the document
            const document =
                await DocumentService.archiveDocumentByOcrS3Key(ocrS3Key);

            // Check if this is a SharePoint document
            if (document.sharepointSiteId) {
                // Publish message to Worker Queue SQS
                await SQSService.publishMessage({
                    messageType: 'DOCUMENT_ARCHIVED',
                    data: {
                        documentId: document.id,
                        ocrS3Key: document.ocrS3Key,
                        sharepointSiteId: document.sharepointSiteId,
                        s3Key: document.s3Key,
                    },
                    queueUrl: config.aws.sqs.workerQueueUrl,
                });

                logger.info(
                    'Published DOCUMENT_ARCHIVED message to Worker Queue',
                    {
                        documentId: document.id,
                        sharepointSiteId: document.sharepointSiteId,
                    },
                );
            }

            ResponseUtil.success(res, {
                document: {
                    id: document.id,
                    status: document.status,
                    sharepointSiteId: document.sharepointSiteId,
                },
                messageSent: !!document.sharepointSiteId,
            });
        }
        catch (error) {
            logger.error('Error archiving document', {
                error,
                ocrS3Key,
            });
            ResponseUtil.error(res, 'Error archiving document', 500);
        }
    }
}
