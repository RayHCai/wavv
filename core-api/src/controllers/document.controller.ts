import { Response } from 'express';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';
import { SQSService } from '@/services/sqs.service';
import { DocumentQueueService } from '@/services/document-queue.service';
import { prisma } from '@/lib/prisma';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';

import { config } from '@/config/env';
import { ServiceAuthRequest, ErrorCode } from '@/types';

const DEFAULT_SIGNED_URL_EXPIRY = 3600;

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
                source: source || 'SHAREPOINT', // SharePoint document source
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
                ErrorCode.UNAUTHORIZED,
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

        // Check if pagination params are present
        const hasPagination = req.query.page || req.query.limit;

        try {
            if (hasPagination) {
                const page = Math.max(
                    1,
                    parseInt((req.query.page as string) || '1', 10),
                );
                const limit = Math.min(
                    100,
                    Math.max(
                        1,
                        parseInt((req.query.limit as string) || '50', 10),
                    ),
                );
                const status = (req.query.status as string) || undefined;
                const search = (req.query.search as string) || undefined;
                const source = (req.query.source as string) || undefined;
                const type = (req.query.type as string) || undefined;
                const sortBy = (req.query.sortBy as string) || undefined;
                const sortOrder =
                    (req.query.sortOrder as 'asc' | 'desc') || undefined;

                const result =
                    await DocumentService.findDocumentsByOrganizationIdPaginated(
                        organizationId,
                        {
                            page,
                            limit,
                            status,
                            search,
                            source,
                            type,
                            sortBy,
                            sortOrder,
                        },
                    );

                ResponseUtil.success(res, result);
            }
            else {
                // Legacy: return all documents (no pagination)
                const documents =
                    await DocumentService.findDocumentsByOrganizationId(
                        organizationId,
                    );
                ResponseUtil.success(res, { documents });
            }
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
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            if (document.source === 'AGENT') {
                ResponseUtil.error(
                    res,
                    'Agent-produced documents cannot be re-embedded',
                    400,
                );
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
                !req.isAdminDashboard &&
                (!req.authContext ||
                    req.authContext.organizationId !== document.organizationId)
            ) {
                throw new ForbiddenError(
                    'You do not have permission to re-embed this document',
                );
            }

            if (!document.ocrS3Key) {
                ResponseUtil.error(
                    res,
                    'Document has not been processed yet. Cannot re-embed.',
                    400,
                );
                return;
            }

            const signedUrl = await s3Service.getSignedDownloadUrl({
                key: document.ocrS3Key,
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
            });

            const sharepointSiteId =
                document.sharepointSite?.id ||
                document.sharepointSiteId ||
                undefined;

            const result = await DocumentQueueService.dispatchDocumentOperation(
                {
                    documentId: document.id,
                    documentKey: document.ocrS3Key,
                    signedUrl,
                    organizationId: document.organizationId,
                    filename: document.filename,
                    triggeredBy: req.isAdminDashboard
                        ? 'WAVV'
                        : req.authContext?.userId || 'system',
                    sharepointSiteId,
                    messageType: 'reembed-document',
                    queueUrl: config.aws.sqs.reembedQueueUrl,
                    parentJobName: `Re-embed Document: ${document.filename}`,
                    childJobName: `Embed Document: ${document.filename}`,
                    parentJobDescription: `Re-embedding document ${document.filename}`,
                    childJobDescription: `Embedding document ${document.filename}`,
                    documentStatusPhase: 'EMBEDDING',
                    extraMessageData: {
                        sharepointSiteId,
                        resume: !!resume,
                    },
                },
            );

            ResponseUtil.success(res, {
                message: 'Re-embed request submitted successfully',
                documentId: document.id,
                ...result,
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
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            if (document.source === 'AGENT') {
                ResponseUtil.error(
                    res,
                    'Agent-produced documents cannot be re-processed',
                    400,
                );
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
                !req.isAdminDashboard &&
                (!req.authContext ||
                    req.authContext.organizationId !== document.organizationId)
            ) {
                throw new ForbiddenError(
                    'You do not have permission to re-process this document',
                );
            }

            if (!document.s3Key) {
                ResponseUtil.error(
                    res,
                    'Document does not have an associated S3 file',
                    400,
                );
                return;
            }

            const signedUrl = await s3Service.getSignedDownloadUrl({
                key: document.s3Key,
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
            });

            const result = await DocumentQueueService.dispatchDocumentOperation(
                {
                    documentId: document.id,
                    documentKey: document.s3Key,
                    signedUrl,
                    organizationId: document.organizationId,
                    filename: document.filename,
                    triggeredBy: req.isAdminDashboard
                        ? 'WAVV'
                        : req.authContext?.userId || 'system',
                    messageType: 'reprocess-document',
                    queueUrl: config.aws.sqs.reprocessQueueUrl,
                    parentJobName: `Re-process Document: ${document.filename}`,
                    childJobName: `Process Document: ${document.filename}`,
                    parentJobDescription: `Re-processing document ${document.filename}`,
                    childJobDescription: `Processing document ${document.filename} with Docling`,
                    documentStatusPhase: 'PROCESSING',
                },
            );

            ResponseUtil.success(res, {
                message: 'Re-process request submitted successfully',
                documentId: document.id,
                ...result,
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

        const { failureReason, failureMessage, failureDetails } =
            req.body ?? {};

        try {
            const document = await DocumentService.markDocumentFailed(id, {
                failureReason,
                failureMessage,
                failureDetails,
            });

            logger.info('Document marked as failed', {
                documentId: id,
                failureReason,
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

    /**
     * GET /api/v1/tax-library-documents/organization/:organizationId
     * Returns tax-library-sourced documents for the authenticated user's organization.
     */
    static async getTaxLibraryDocuments(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { organizationId } = req.params;

        if (!organizationId) {
            ResponseUtil.error(res, 'Organization ID is required', 400);
            return;
        }

        if (
            !req.authContext ||
            req.authContext.organizationId !== organizationId
        ) {
            throw new ForbiddenError(
                'You do not have permission to access these documents',
            );
        }

        try {
            const documents =
                await DocumentService.findTaxLibraryDocumentsByOrganizationId(
                    organizationId,
                );

            const taxLibraryDocuments = documents.map((doc) => ({
                id: doc.id,
                organizationId: doc.organizationId,
                documentId: doc.id,
                createdAt: doc.createdAt,
                updatedAt: doc.updatedAt,
                document: {
                    id: doc.id,
                    filename: doc.filename,
                    originalName: doc.originalName,
                    filesize: doc.filesize,
                    mimeType: doc.mimeType,
                    status: doc.status,
                    createdAt: doc.createdAt,
                    updatedAt: doc.updatedAt,
                    uploadedByUser: doc.createdBy ?? null,
                    sharepointSite: doc.sharepointSite ?? null,
                },
            }));

            ResponseUtil.success(res, { taxLibraryDocuments });
        }
        catch (error) {
            logger.error('Error fetching tax library documents', {
                error,
                organizationId,
            });
            ResponseUtil.error(
                res,
                'Error fetching tax library documents',
                500,
            );
        }
    }
}
