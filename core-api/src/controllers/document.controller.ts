import { Response } from 'express';
import crypto from 'crypto';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';
import { SQSService } from '@/services/sqs.service';
import { ServiceJobService } from '@/services/service-job.service';
import { prisma } from '@/lib/prisma';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';

import { config } from '@/config/env';
import { ServiceAuthRequest } from '@/types';
import { DocumentSource } from '@prisma/client';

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
            sharepointSiteId,
            metadata,
            source,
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
                    where: { id: sharepointSiteId },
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

            // Create document (SharePoint documents don't have createdById user)
            const result = await DocumentService.createDocument({
                filename,
                originalName,
                filesize,
                mimeType,
                fileHash,
                s3Key,
                organizationId,
                createdById: undefined, // SharePoint documents have no specific uploader
                sharepointSiteId: sharepointSite.id,
                metadata,
                upsertOnHash: req.body.upsertOnHash, // Support upsert behavior
                source: source || 'SHAREPOINT_SYNC', // SharePoint document source
            });

            logger.info('Document created via create-document endpoint', {
                documentId: result.document.id,
                organizationId,
                hasS3: !!s3Key,
                hasSharePoint: !!sharepointSiteId,
                wasExisting: result.wasExisting,
            });

            ResponseUtil.success(
                res,
                {
                    document: result.document,
                    wasExisting: result.wasExisting,
                },
                result.wasExisting ? 200 : 201,
            );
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
        // Get filenames, organizationId, and source
        const files = req.body.files as string[];
        const organizationId = req.body.organizationId as string;
        const requestSource = req.body.source as string;

        if (!files || !Array.isArray(files) || files.length === 0) {
            ResponseUtil.error(res, 'No files provided for upload', 400);
            return;
        }

        if (!organizationId) {
            ResponseUtil.error(res, 'organizationId is required', 400);
            return;
        }

        if (!requestSource) {
            ResponseUtil.error(res, 'source is required', 400);
            return;
        }

        // Validate source parameter
        const validSources = ['chat', 'task', 'library', 'organization'];
        if (!validSources.includes(requestSource)) {
            ResponseUtil.error(
                res,
                `Invalid source. Must be one of: ${validSources.join(', ')}`,
                400,
            );
            return;
        }

        // Check if user has permission to upload to this organization
        if (
            !req.authContext ||
            req.authContext.organizationId !== organizationId
        ) {
            throw new ForbiddenError(
                'You do not have permission to upload documents to this organization',
            );
        }

        try {
            // Get database user ID from auth context (not Clerk ID)
            const userId = req.authContext!.userId;

            // Map request source to storage source
            // chat/task -> user-scoped storage
            // library/organization -> organization-scoped storage
            const storageSource: 'user' | 'organization' =
                requestSource === 'chat' || requestSource === 'task'
                    ? 'user'
                    : 'organization';

            // Map request source to DocumentSource
            const sourceMap: Record<string, DocumentSource> = {
                chat: 'CHAT_UPLOAD',
                task: 'TASK_UPLOAD',
                library: 'TAX_LIBRARY_UPLOAD',
                organization: 'USER_UPLOAD',
            };
            const documentSource = sourceMap[requestSource] || 'USER_UPLOAD';

            // TODO: Validate filenames (proper MIME types, size limits, etc)

            // Generate pre-signed URLS for each file
            // Creates a document and a parent job per file
            // !: Consider p-limit if this becomes a performance issue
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

                    // Use UUID prefix to ensure unique filenames
                    const uniqueFilename = `${uuid}-${filename}`;

                    // Generate S3 key based on storage source
                    const key =
                        storageSource === 'user'
                            ? `user/${userId}/${uniqueFilename}`
                            : `organization/${organizationId}/${uniqueFilename}`;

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

                    const result = await DocumentService.createDocument({
                        filename,
                        originalName: filename,
                        filesize: BigInt(0), // Will be updated after upload
                        mimeType: 'application/octet-stream', // Will be updated after upload
                        fileHash: temporaryHash,
                        s3Key: key,
                        createdById: userId,
                        organizationId,
                        source: documentSource,
                    });

                    // Create a parent job for this file
                    const parentJobResult =
                        await ServiceJobService.createServiceJob({
                            jobName: `Document Upload: ${requestSource}`,
                            description: `Uploading ${filename} from ${requestSource} for organization`,
                            triggeredBy: userId,
                            organizationId,
                            documentId: result.document.id,
                        });

                    logger.info('Created parent service job for document', {
                        parentJobId: parentJobResult.job.id,
                        documentId: result.document.id,
                        filename,
                        source: requestSource,
                    });

                    return {
                        key,
                        url,
                        documentId: result.document.id,
                        parentJobId: parentJobResult.job.id,
                        existing: false,
                    };
                }),
            );

            ResponseUtil.success(res, {
                uploadUrls,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error generating upload URLs', {
                error,
                organizationId,
                source: requestSource,
            });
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

        // Check if document is already ready - skip processing
        if (document.status === 'READY') {
            logger.info('Document already processed, skipping', {
                key,
                documentId: document.id,
                status: document.status,
            });
            ResponseUtil.success(res, {
                signedS3Url: null,
                documentId: document.id,
                organizationId: document.organizationId,
                status: document.status,
                alreadyProcessed: true,
            });
            return;
        }

        try {
            const signedS3Url = await s3Service.getSignedDownloadUrl({
                key,
            });

            ResponseUtil.success(res, {
                signedS3Url,
                documentId: document.id,
                organizationId: document.organizationId,
                status: document.status,
                alreadyProcessed: false,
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

        // Check if document is already ready - return existing OCR key
        if (document.status === 'READY') {
            logger.info(
                'Document already completed, returning existing OCR key',
                {
                    key,
                    documentId: document.id,
                    status: document.status,
                    ocrS3Key: document.ocrS3Key,
                },
            );
            ResponseUtil.success(res, {
                s3Url: null,
                ocrS3Key: document.ocrS3Key,
                alreadyCompleted: true,
            });
            return;
        }

        try {
            // Validate organizationId exists
            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document must have an organizationId for processing',
                    400,
                );
                return;
            }

            // Get new key for processed document
            const ocrDocumentKey = `processed/${document.organizationId}/${document.id}.json`;

            const s3Url = await s3Service.getSignedUploadUrl({
                key: ocrDocumentKey,
            });

            // Update OCR S3 key
            await DocumentService.updateDocumentOcrS3Key(key, ocrDocumentKey);

            ResponseUtil.success(res, {
                s3Url,
                ocrS3Key: ocrDocumentKey,
                alreadyCompleted: false,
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

            // If the document has already progressed past UPLOADING, signal
            // the orchestrator to skip GPU dispatch. FAILED documents are
            // excluded so the reprocess flow can still re-dispatch them.
            const PAST_UPLOAD_STATUSES = [
                'PROCESSING',
                'EMBEDDING',
                'READY',
            ] as const;
            const alreadyProcessed = (
                PAST_UPLOAD_STATUSES as readonly string[]
            ).includes(document.status);

            if (alreadyProcessed) {
                logger.info(
                    'Document already past upload phase, skipping GPU dispatch',
                    {
                        s3Key,
                        documentId: document.id,
                        status: document.status,
                    },
                );
                ResponseUtil.success(res, {
                    signedS3Url: null,
                    expiresIn: expiresIn || 3600,
                    documentId: document.id,
                    organizationId: document.organizationId,
                    status: document.status,
                    alreadyProcessed: true,
                });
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
                organizationId: document.organizationId,
                status: document.status,
                alreadyProcessed: false,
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

            // For agent auth, verify the document belongs to the agent's org
            if (req.isAgentAuth) {
                if (
                    !req.authContext ||
                    req.authContext.organizationId !== document.organizationId
                ) {
                    ResponseUtil.error(
                        res,
                        'You do not have permission to access this document',
                        403,
                    );
                    return;
                }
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
                originalName: document.originalName,
                sharepointSiteId: document.sharepointSiteId,
                organizationId: document.organizationId,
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

    static async getDocumentById(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document is not associated with an organization',
                    400,
                );
                return;
            }

            if (
                !req.authContext ||
                req.authContext.organizationId !== document.organizationId
            ) {
                throw new ForbiddenError(
                    'You do not have permission to view this document',
                );
            }

            ResponseUtil.success(res, { document });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error fetching document', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error fetching document', 500);
        }
    }

    /**
     * Get a signed S3 download URL for a document by its ID
     * GET /api/v1/documents/:id/download-url
     */
    static async getDocumentDownloadUrlById(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document is not associated with an organization',
                    400,
                );
                return;
            }

            if (
                !req.authContext ||
                req.authContext.organizationId !== document.organizationId
            ) {
                throw new ForbiddenError(
                    'You do not have permission to access this document',
                );
            }

            if (!document.s3Key) {
                ResponseUtil.error(
                    res,
                    'Document does not have an associated S3 key',
                    400,
                );
                return;
            }

            const downloadUrl = await s3Service.getSignedDownloadUrl({
                key: document.s3Key,
                expiresIn: 3600,
            });

            ResponseUtil.success(res, {
                signedS3Url: downloadUrl,
                expiresIn: 3600,
                documentId: document.id,
                filename: document.filename,
                originalName: document.originalName,
                mimeType: document.mimeType,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error generating document download URL by ID', {
                error,
                documentId: id,
            });
            ResponseUtil.error(
                res,
                'Error generating document download URL',
                500,
            );
        }
    }

    /**
     * Get a signed S3 download URL for a document's OCR file by its ID
     * GET /api/v1/documents/:id/ocr-download-url
     */
    static async getOcrDocumentDownloadUrlById(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document is not associated with an organization',
                    400,
                );
                return;
            }

            if (
                !req.authContext ||
                req.authContext.organizationId !== document.organizationId
            ) {
                throw new ForbiddenError(
                    'You do not have permission to access this document',
                );
            }

            if (!document.ocrS3Key) {
                ResponseUtil.error(
                    res,
                    'Document does not have a processed OCR file',
                    400,
                );
                return;
            }

            const downloadUrl = await s3Service.getSignedDownloadUrl({
                key: document.ocrS3Key,
                expiresIn: 3600,
            });

            ResponseUtil.success(res, {
                signedS3Url: downloadUrl,
                expiresIn: 3600,
                documentId: document.id,
                filename: document.filename,
                originalName: document.originalName,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error generating OCR document download URL by ID', {
                error,
                documentId: id,
            });
            ResponseUtil.error(
                res,
                'Error generating OCR document download URL',
                500,
            );
        }
    }

    /**
     * Search documents within the user's organization
     * GET /api/v1/documents/search?q=term&limit=20
     */
    static async searchDocuments(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        if (!req.authContext) {
            ResponseUtil.error(
                res,
                'Auth context required',
                401,
                'UNAUTHORIZED',
            );
            return;
        }

        const query = (req.query.q as string) || '';
        const limit = Math.min(
            parseInt((req.query.limit as string) || '20', 10),
            50,
        );

        try {
            const documents = await DocumentService.searchDocuments(
                req.authContext.organizationId,
                query,
                { limit },
            );

            ResponseUtil.success(res, documents);
        }
        catch (error) {
            logger.error('Error searching documents', { error });
            ResponseUtil.error(res, 'Error searching documents', 500);
        }
    }

    static async getOrganizationDocuments(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { organizationId } = req.params;

        if (!organizationId) {
            ResponseUtil.error(res, 'Organization ID is required', 400);
            return;
        }

        try {
            const documents =
                await DocumentService.findDocumentsByOrganizationId(
                    organizationId,
                );

            ResponseUtil.success(res, { documents });
        }
        catch (error) {
            logger.error('Error fetching organization documents', {
                error,
                organizationId,
            });
            ResponseUtil.error(
                res,
                'Error fetching organization documents',
                500,
            );
        }
    }

    static async reEmbedDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;
        const { resume = false } = req.body || {};

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            // Find the document by ID
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            // Check if user has ORG_EDIT permission on the document's organization
            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document is not associated with an organization',
                    400,
                );
                return;
            }

            if (
                !req.authContext ||
                req.authContext.organizationId !== document.organizationId
            ) {
                throw new ForbiddenError(
                    'You do not have permission to re-embed this document',
                );
            }

            // Check if document has been processed (has OCR key)
            if (!document.ocrS3Key) {
                ResponseUtil.error(
                    res,
                    'Document has not been processed yet. Cannot re-embed.',
                    400,
                );
                return;
            }

            // Get signed URL for the OCR document
            const signedUrl = await s3Service.getSignedDownloadUrl({
                key: document.ocrS3Key,
                expiresIn: 3600,
            });

            // Get the SharePoint site ID (optional - not all documents are from SharePoint)
            const sharepointSiteId =
                document.sharepointSite?.id ||
                document.sharepointSiteId ||
                undefined;

            // Create parent job for re-embed operation
            let parentJob;
            let childJob;
            try {
                const parentResult = await ServiceJobService.createServiceJob({
                    jobName: `Re-embed Document: ${document.filename}`,
                    description: `Re-embedding document ${document.filename}`,
                    triggeredBy: req.authContext?.userId || 'system',
                    organizationId: document.organizationId,
                    documentId: document.id,
                    sharepointSiteId,
                });
                parentJob = parentResult.job;

                // Create child job for embedding task
                const childResult = await ServiceJobService.createServiceJob({
                    jobName: `Embed Document: ${document.filename}`,
                    description: `Embedding document ${document.filename}`,
                    triggeredBy: req.authContext?.userId || 'system',
                    organizationId: document.organizationId,
                    documentId: document.id,
                    parentJobId: parentJob.id,
                    documentStatusPhase: 'EMBEDDING',
                });
                childJob = childResult.job;

                logger.info('Created parent and child jobs for re-embed', {
                    documentId: document.id,
                    parentJobId: parentJob.id,
                    childJobId: childJob.id,
                });
            }
            catch (jobError) {
                logger.error('Failed to create service jobs for re-embed', {
                    error: jobError,
                    documentId: document.id,
                });
                ResponseUtil.error(
                    res,
                    'Failed to create job tracking for re-embed operation',
                    500,
                );
                return;
            }

            // Publish SQS message for re-embedding with job IDs
            let messageId;
            try {
                messageId = await SQSService.publishMessage({
                    messageType: 'reembed-document',
                    data: {
                        documentId: document.id,
                        documentKey: document.ocrS3Key,
                        documentUrl: signedUrl,
                        sharepointSiteId,
                        parentJobId: parentJob.id,
                        childJobId: childJob.id,
                        organizationId: document.organizationId,
                        filename: document.filename,
                        resume: !!resume,
                    },
                    queueUrl: config.aws.sqs.reembedQueueUrl,
                    messageGroupId: document.id,
                });

                logger.info('Re-embed document request published to SQS', {
                    documentId: document.id,
                    messageId,
                    sharepointSiteId,
                    parentJobId: parentJob.id,
                    childJobId: childJob.id,
                });
            }
            catch (sqsError) {
                // Mark jobs as FAILED if SQS publish fails
                logger.error('Failed to publish re-embed message to SQS', {
                    error: sqsError,
                    documentId: document.id,
                });

                try {
                    await ServiceJobService.updateJobStatus(
                        childJob.id,
                        'FAILED',
                    );
                    await ServiceJobService.updateJobStatus(
                        parentJob.id,
                        'FAILED',
                    );
                }
                catch (updateError) {
                    logger.error(
                        'Failed to update job status after SQS error',
                        {
                            error: updateError,
                            childJobId: childJob.id,
                            parentJobId: parentJob.id,
                        },
                    );
                }

                ResponseUtil.error(
                    res,
                    'Failed to submit re-embed request to queue',
                    500,
                );
                return;
            }

            ResponseUtil.success(res, {
                message: 'Re-embed request submitted successfully',
                documentId: document.id,
                messageId,
                parentJobId: parentJob.id,
                childJobId: childJob.id,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error submitting re-embed request', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error submitting re-embed request', 500);
        }
    }

    static async reProcessDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            // Find the document by ID
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            // Check if user has ORG_EDIT permission on the document's organization
            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document is not associated with an organization',
                    400,
                );
                return;
            }

            if (
                !req.authContext ||
                req.authContext.organizationId !== document.organizationId
            ) {
                throw new ForbiddenError(
                    'You do not have permission to re-process this document',
                );
            }

            // Check if document has an S3 key (original document)
            if (!document.s3Key) {
                ResponseUtil.error(
                    res,
                    'Document does not have an associated S3 file',
                    400,
                );
                return;
            }

            // Get signed URL for the original document
            const signedUrl = await s3Service.getSignedDownloadUrl({
                key: document.s3Key,
                expiresIn: 3600,
            });

            // Create parent job for re-process operation
            let parentJob;
            let childJob;
            try {
                const parentResult = await ServiceJobService.createServiceJob({
                    jobName: `Re-process Document: ${document.filename}`,
                    description: `Re-processing document ${document.filename}`,
                    triggeredBy: req.authContext?.userId || 'system',
                    organizationId: document.organizationId,
                    documentId: document.id,
                });
                parentJob = parentResult.job;

                // Create child job for processing task
                const childResult = await ServiceJobService.createServiceJob({
                    jobName: `Process Document: ${document.filename}`,
                    description: `Processing document ${document.filename} with Docling`,
                    triggeredBy: req.authContext?.userId || 'system',
                    organizationId: document.organizationId,
                    documentId: document.id,
                    parentJobId: parentJob.id,
                    documentStatusPhase: 'PROCESSING',
                });
                childJob = childResult.job;

                logger.info('Created parent and child jobs for re-process', {
                    documentId: document.id,
                    parentJobId: parentJob.id,
                    childJobId: childJob.id,
                });
            }
            catch (jobError) {
                logger.error('Failed to create service jobs for re-process', {
                    error: jobError,
                    documentId: document.id,
                });
                ResponseUtil.error(
                    res,
                    'Failed to create job tracking for re-process operation',
                    500,
                );
                return;
            }

            // Publish SQS message for re-processing with job IDs
            let messageId;
            try {
                messageId = await SQSService.publishMessage({
                    messageType: 'reprocess-document',
                    data: {
                        documentId: document.id,
                        documentKey: document.s3Key,
                        documentUrl: signedUrl,
                        parentJobId: parentJob.id,
                        childJobId: childJob.id,
                        organizationId: document.organizationId,
                        filename: document.filename,
                    },
                    queueUrl: config.aws.sqs.reprocessQueueUrl,
                    messageGroupId: document.id,
                });

                logger.info('Re-process document request published to SQS', {
                    documentId: document.id,
                    messageId,
                    parentJobId: parentJob.id,
                    childJobId: childJob.id,
                });
            }
            catch (sqsError) {
                // Mark jobs as FAILED if SQS publish fails
                logger.error('Failed to publish re-process message to SQS', {
                    error: sqsError,
                    documentId: document.id,
                });

                try {
                    await ServiceJobService.updateJobStatus(
                        childJob.id,
                        'FAILED',
                    );
                    await ServiceJobService.updateJobStatus(
                        parentJob.id,
                        'FAILED',
                    );
                }
                catch (updateError) {
                    logger.error(
                        'Failed to update job status after SQS error',
                        {
                            error: updateError,
                            childJobId: childJob.id,
                            parentJobId: parentJob.id,
                        },
                    );
                }

                ResponseUtil.error(
                    res,
                    'Failed to submit re-process request to queue',
                    500,
                );
                return;
            }

            ResponseUtil.success(res, {
                message: 'Re-process request submitted successfully',
                documentId: document.id,
                messageId,
                parentJobId: parentJob.id,
                childJobId: childJob.id,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error submitting re-process request', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error submitting re-process request', 500);
        }
    }

    static async deleteDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            // 1. Find and verify document exists
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                // Idempotent: Already deleted
                ResponseUtil.success(res, {
                    message: 'Document already deleted',
                    alreadyDeleted: true,
                });
                return;
            }

            // 2. Check if already deleted (idempotent)
            if (document.status === 'DELETING' || document.deletedAt) {
                ResponseUtil.success(res, {
                    message: 'Document already deleted',
                    alreadyDeleted: true,
                });
                return;
            }

            // 3. Permission check
            if (!document.organizationId) {
                ResponseUtil.error(
                    res,
                    'Document is not associated with an organization',
                    400,
                );
                return;
            }

            if (
                !req.authContext ||
                req.authContext.organizationId !== document.organizationId
            ) {
                throw new ForbiddenError(
                    'You do not have permission to delete this document',
                );
            }

            // 4. Set status to DELETING (in transaction)
            const deletingDoc = await DocumentService.deleteDocument(id);

            if (!deletingDoc) {
                ResponseUtil.success(res, {
                    message: 'Document already deleted',
                    alreadyDeleted: true,
                });
                return;
            }

            // 5. Delete S3 files (idempotent operations)
            const s3Deletions = [];

            if (document.s3Key) {
                s3Deletions.push(
                    s3Service.deleteFile(document.s3Key).catch((error) => {
                        logger.error('Failed to delete original S3 file', {
                            error,
                            s3Key: document.s3Key,
                            documentId: id,
                        });
                        // Don't throw - S3 deletion failure shouldn't block
                    }),
                );
            }

            if (document.ocrS3Key) {
                s3Deletions.push(
                    s3Service.deleteFile(document.ocrS3Key).catch((error) => {
                        logger.error('Failed to delete OCR S3 file', {
                            error,
                            ocrS3Key: document.ocrS3Key,
                            documentId: id,
                        });
                        // Don't throw - S3 deletion failure shouldn't block
                    }),
                );
            }

            // Wait for S3 deletions
            await Promise.all(s3Deletions);

            // 6. Publish deletion message to SQS for Weaviate cleanup
            try {
                const messageId = await SQSService.publishMessage({
                    messageType: 'delete-document',
                    data: {
                        documentId: document.id,
                        organizationId: document.organizationId,
                        s3Key: document.s3Key,
                        ocrS3Key: document.ocrS3Key,
                    },
                    queueUrl: config.aws.sqs.deletionQueueUrl,
                });

                logger.info('Document deletion request published to SQS', {
                    documentId: id,
                    messageId,
                    organizationId: document.organizationId,
                });
            }
            catch (sqsError) {
                logger.error('Failed to publish deletion message to SQS', {
                    error: sqsError,
                    documentId: id,
                });
                // Continue - document is marked as DELETING, can be retried
                ResponseUtil.error(
                    res,
                    'Failed to submit deletion request to queue',
                    500,
                );
                return;
            }

            logger.info('Document deletion initiated successfully', {
                documentId: id,
                organizationId: document.organizationId,
                hadS3File: !!document.s3Key,
                hadOcrFile: !!document.ocrS3Key,
            });

            ResponseUtil.success(res, {
                message: 'Document deletion initiated successfully',
                documentId: id,
                alreadyDeleted: false,
            });
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error deleting document', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error deleting document', 500);
        }
    }

    static async markDocumentDeleted(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            // Mark document as fully deleted
            const document = await DocumentService.markDocumentDeleted(id);

            logger.info('Document marked as deleted by orchestrator', {
                documentId: id,
            });

            ResponseUtil.success(res, {
                message: 'Document marked as deleted',
                documentId: id,
                deletedAt: document.deletedAt,
            });
        }
        catch (error) {
            logger.error('Error marking document as deleted', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error marking document as deleted', 500);
        }
    }

    static async updateDocumentStatus(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;
        const { status } = req.body;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        if (!status) {
            ResponseUtil.error(res, 'Status is required', 400);
            return;
        }

        // Validate status is a valid DocumentStatus enum value
        const validStatuses = [
            'UPLOADING',
            'PROCESSING',
            'EMBEDDING',
            'READY',
            'FAILED',
            'DELETING',
            'DELETED',
        ];

        if (!validStatuses.includes(status)) {
            ResponseUtil.error(
                res,
                `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
                400,
            );
            return;
        }

        try {
            const document = await DocumentService.updateDocumentStatus(
                id,
                status,
            );

            logger.info('Document status updated', {
                documentId: id,
                status,
                updatedBy: 'service-api',
            });

            ResponseUtil.success(res, {
                message: 'Document status updated',
                documentId: id,
                status: document.status,
            });
        }
        catch (error) {
            logger.error('Error updating document status', {
                error,
                documentId: id,
                status,
            });
            ResponseUtil.error(res, 'Error updating document status', 500);
        }
    }

    static async markDocumentFailed(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            const document = await DocumentService.markDocumentFailed(id);

            logger.info('Document marked as failed', {
                documentId: id,
            });

            ResponseUtil.success(res, {
                message: 'Document marked as failed',
                documentId: id,
                status: document.status,
            });
        }
        catch (error) {
            logger.error('Error marking document as failed', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error marking document as failed', 500);
        }
    }

    static async canRetryDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            const canRetry = await DocumentService.canRetryDocument(id);

            logger.info('Document retry check', {
                documentId: id,
                canRetry,
            });

            ResponseUtil.success(res, {
                documentId: id,
                canRetry,
            });
        }
        catch (error) {
            logger.error('Error checking if document can be retried', {
                error,
                documentId: id,
            });
            ResponseUtil.error(
                res,
                'Error checking if document can be retried',
                500,
            );
        }
    }

    static async incrementRetryCount(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;

        if (!id) {
            ResponseUtil.error(res, 'Document ID is required', 400);
            return;
        }

        try {
            await DocumentService.incrementRetryCount(id);

            logger.info('Document retry count incremented', {
                documentId: id,
            });

            ResponseUtil.success(res, {
                message: 'Retry count incremented',
                documentId: id,
            });
        }
        catch (error) {
            logger.error('Error incrementing document retry count', {
                error,
                documentId: id,
            });
            ResponseUtil.error(res, 'Error incrementing retry count', 500);
        }
    }
}
