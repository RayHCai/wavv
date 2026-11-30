import { Response } from 'express';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';
import { DocumentQueueService } from '@/services/document-queue.service';
import { prisma } from '@/lib/prisma';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';
import {
    handleControllerError,
    requireDocumentOrgAccess,
    DEFAULT_SIGNED_URL_EXPIRY,
} from '@/utils/controller-helpers';

import { config } from '@/config/env';
import { ServiceAuthRequest, ErrorCode } from '@/types';

/**
 * Configuration for the shared _reprocessOrReembed helper.
 * The only differences between reEmbed and reProcess are captured here.
 */
interface ReprocessOrReembedConfig {
    /** Which S3 key to use on the document ('ocrS3Key' for re-embed, 's3Key' for re-process) */
    s3KeyField: 'ocrS3Key' | 's3Key';
    /** Error message when the required S3 key is missing */
    missingKeyError: string;
    /** Error message when the document is agent-produced */
    agentError: string;
    /** SQS message type */
    messageType: string;
    /** SQS queue URL */
    queueUrl: string;
    /** Parent job name template (receives filename) */
    parentJobName: (filename: string) => string;
    /** Child job name template (receives filename) */
    childJobName: (filename: string) => string;
    /** Parent job description template (receives filename) */
    parentJobDescription: (filename: string) => string;
    /** Child job description template (receives filename) */
    childJobDescription: (filename: string) => string;
    /** Document status phase to set */
    documentStatusPhase: 'EMBEDDING' | 'PROCESSING';
    /** Optional extra data to merge into the SQS message */
    extraMessageData?: (
        req: ServiceAuthRequest,
        document: any,
    ) => Record<string, unknown> | undefined;
}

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

            if (!requireDocumentOrgAccess(document, req, res)) return;

            ResponseUtil.success(res, { document });
        }
        catch (error) {
            handleControllerError(res, error, 'fetch document', {
                documentId: id,
            });
        }
    }

    /**
     * Search documents within the user's organization
     * GET /api/v1/documents/search?q=term&limit=20&offset=0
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
        const offset = Math.max(
            parseInt((req.query.offset as string) || '0', 10),
            0,
        );

        try {
            const documents = await DocumentService.searchDocuments(
                req.authContext.organizationId,
                query,
                { limit, offset },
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
        return DocumentController._reprocessOrReembed(req, res, {
            s3KeyField: 'ocrS3Key',
            missingKeyError:
                'Document has not been processed yet. Cannot re-embed.',
            agentError: 'Agent-produced documents cannot be re-embedded',
            messageType: 'reembed-document',
            queueUrl: config.aws.sqs.reembedQueueUrl,
            parentJobName: (f) => `Re-embed Document: ${f}`,
            childJobName: (f) => `Embed Document: ${f}`,
            parentJobDescription: (f) => `Re-embedding document ${f}`,
            childJobDescription: (f) => `Embedding document ${f}`,
            documentStatusPhase: 'EMBEDDING',
            extraMessageData: (r, doc) => {
                const { resume = false } = r.body || {};
                const sharepointSiteId =
                    doc.sharepointSite?.id || doc.sharepointSiteId || undefined;
                return { sharepointSiteId, resume: !!resume };
            },
        });
    }

    static async reProcessDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        return DocumentController._reprocessOrReembed(req, res, {
            s3KeyField: 's3Key',
            missingKeyError: 'Document does not have an associated S3 file',
            agentError: 'Agent-produced documents cannot be re-processed',
            messageType: 'reprocess-document',
            queueUrl: config.aws.sqs.reprocessQueueUrl,
            parentJobName: (f) => `Re-process Document: ${f}`,
            childJobName: (f) => `Process Document: ${f}`,
            parentJobDescription: (f) => `Re-processing document ${f}`,
            childJobDescription: (f) => `Processing document ${f} with Docling`,
            documentStatusPhase: 'PROCESSING',
        });
    }

    /**
     * Shared helper for reEmbedDocument and reProcessDocument.
     * All behavioural differences are captured in the config object.
     */
    private static async _reprocessOrReembed(
        req: ServiceAuthRequest,
        res: Response,
        cfg: ReprocessOrReembedConfig,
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
                ResponseUtil.error(res, cfg.agentError, 400);
                return;
            }

            if (!requireDocumentOrgAccess(document, req, res)) return;

            const documentKey = document[cfg.s3KeyField];
            if (!documentKey) {
                ResponseUtil.error(res, cfg.missingKeyError, 400);
                return;
            }

            const signedUrl = await s3Service.getSignedDownloadUrl({
                key: documentKey,
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
            });

            const sharepointSiteId =
                document.sharepointSite?.id ||
                document.sharepointSiteId ||
                undefined;

            const extraMessageData = cfg.extraMessageData?.(req, document);

            const result = await DocumentQueueService.dispatchDocumentOperation(
                {
                    documentId: document.id,
                    documentKey,
                    signedUrl,
                    organizationId: document.organizationId!,
                    filename: document.filename,
                    triggeredBy: req.isAdminDashboard
                        ? 'WAVV'
                        : req.authContext?.userId || 'system',
                    sharepointSiteId,
                    messageType: cfg.messageType,
                    queueUrl: cfg.queueUrl,
                    parentJobName: cfg.parentJobName(document.filename),
                    childJobName: cfg.childJobName(document.filename),
                    parentJobDescription: cfg.parentJobDescription(
                        document.filename,
                    ),
                    childJobDescription: cfg.childJobDescription(
                        document.filename,
                    ),
                    documentStatusPhase: cfg.documentStatusPhase,
                    ...(extraMessageData && { extraMessageData }),
                },
            );

            ResponseUtil.success(res, {
                message: `${cfg.messageType === 'reembed-document' ? 'Re-embed' : 'Re-process'} request submitted successfully`,
                documentId: document.id,
                ...result,
            });
        }
        catch (error) {
            handleControllerError(
                res,
                error,
                `submit ${cfg.messageType} request`,
                {
                    documentId: id,
                },
            );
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
            // Permission check (no admin-dashboard bypass for user-facing delete)
            const document = await DocumentService.findDocumentById(id);

            if (document) {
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
            }

            const { alreadyDeleted } = await DocumentService.initiateDelete(id);

            ResponseUtil.success(res, {
                message: alreadyDeleted
                    ? 'Document already deleted'
                    : 'Document deletion initiated successfully',
                documentId: id,
                alreadyDeleted,
            });
        }
        catch (error) {
            handleControllerError(res, error, 'delete document', {
                documentId: id,
            });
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
