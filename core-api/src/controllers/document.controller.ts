import { Response } from 'express';
import crypto from 'crypto';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';

import { ResponseUtil } from '@/utils/response';
import { config } from '@/config/env';
import { ServiceAuthRequest } from '@/types';
import { logger } from '@/utils/logger';

export class DocumentController {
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

                        return {
                            key: existingDocument.s3Key,
                            url: existingDocument.s3Url || null,
                            documentId: existingDocument.id,
                            existing: true,
                        };
                    }

                    // Generate unique key with UUID to prevent duplication
                    const uuid = crypto.randomUUID();
                    const key = `uploads/${userId}/${uuid}-${filename}`;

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
        catch (error) {
            ResponseUtil.error(res, 'Error generating upload URLs', 500);
        }
    }
}
