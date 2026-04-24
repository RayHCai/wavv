import { Response } from 'express';
import crypto from 'crypto';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';
import { SQSService } from '@/services/sqs.service';
import { ServiceJobService } from '@/services/service-job.service';
import { DocumentQueueService } from '@/services/document-queue.service';
import { prisma } from '@/lib/prisma';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';
import { generateS3Key } from '@/utils/s3-keys';

import * as XLSX from 'xlsx';

import { config } from '@/config/env';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { DocumentOwnerType, DocumentSource } from '@prisma/client';

/** In-memory cache for spreadsheet previews (documentId → { data, expiry }) */
const previewCache = new Map<
    string,
    { data: Record<string, unknown>; expiry: number }
>();
const PREVIEW_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_PREVIEW_FILESIZE = 50 * 1024 * 1024; // 50 MB
const MAX_PREVIEW_ROWS = 200;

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

    /**
     * User upload handler — validates user auth context, resolves user-specific
     * params, and delegates to shared helper.
     */
    static async uploadDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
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

        const userId = req.authContext!.userId;

        // Map request source to DocumentSource
        const sourceMap: Record<string, DocumentSource> = {
            chat: 'USER_UPLOAD',
            task: 'USER_UPLOAD',
            library: 'TAX_LIBRARY',
            organization: 'USER_UPLOAD',
        };

        await DocumentController._handleDocumentUpload(
            {
                files,
                organizationId,
                source: sourceMap[requestSource] || 'USER_UPLOAD',
                ownerType: 'USER',
                createdById: userId,
                triggeredBy: userId,
                requestSourceLabel: requestSource,
                skipDuplicateCheck: false,
            },
            res,
        );
    }

    /**
     * Service upload handler — for WAVV-owned documents.
     * No user context needed; sets ownerType to WAVV.
     */
    static async serviceUploadDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const files = req.body.files as string[];
        const previousDocumentId = req.body.previousDocumentId as
            | string
            | undefined;

        if (!files || !Array.isArray(files) || files.length === 0) {
            ResponseUtil.error(res, 'No files provided for upload', 400);
            return;
        }

        await DocumentController._handleDocumentUpload(
            {
                files,
                source: DocumentSource.WAVV,
                ownerType: 'WAVV',
                createdById: null,
                triggeredBy: 'system',
                requestSourceLabel: 'service',
                skipDuplicateCheck: true,
                previousDocumentId,
            },
            res,
        );
    }

    /**
     * Agent document upload — creates a Document record for an agent-produced
     * file and returns a signed S3 upload URL.
     *
     * POST /api/v1/documents/agent-upload
     * Auth: requireAuth('agent'), loadAuthContext
     */
    static async agentUploadDocument(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { filename, mimeType, filesize } = req.body;

        if (!filename || typeof filename !== 'string') {
            ResponseUtil.error(res, 'Missing required field: filename', 400);
            return;
        }

        const agentTask = req.agentTask;
        if (!agentTask) {
            ResponseUtil.error(res, 'Agent task context required', 403);
            return;
        }

        if (!req.authContext) {
            ResponseUtil.error(res, 'Auth context required', 401);
            return;
        }

        // Enforce single-document-per-task constraint
        const existingDoc = await prisma.document.findUnique({
            where: { agentTaskId: agentTask.id },
        });
        if (existingDoc) {
            ResponseUtil.error(
                res,
                'Agent task already has an output document',
                409,
            );
            return;
        }

        const organizationId = req.authContext.organizationId;
        const createdById = req.authContext.userId;

        try {
            const temporaryHash = crypto
                .createHash('sha256')
                .update(`agent-${agentTask.id}-${filename}-${Date.now()}`)
                .digest('hex');

            const result = await DocumentService.createDocument({
                filename,
                originalName: filename,
                filesize: BigInt(filesize || 0),
                mimeType: mimeType || 'application/octet-stream',
                fileHash: temporaryHash,
                createdById,
                organizationId,
                source: 'AGENT' as DocumentSource,
                ownerType: 'USER' as DocumentOwnerType,
            });

            // Link to agent task
            await prisma.document.update({
                where: { id: result.document.id },
                data: { agentTaskId: agentTask.id },
            });

            // Generate S3 key using the document's ID
            const s3Key = generateS3Key({
                source: 'AGENT' as DocumentSource,
                documentId: result.document.id,
                organizationId,
                filename,
            });

            // Update the document with the generated S3 key
            await DocumentService.updateDocumentS3Key(
                result.document.id,
                s3Key,
            );

            const uploadUrl = await s3Service.getSignedUploadUrl({
                key: s3Key,
                contentType: mimeType || 'application/octet-stream',
            });

            logger.info('Agent document upload initiated', {
                documentId: result.document.id,
                agentTaskId: agentTask.id,
                organizationId,
                filename,
                s3Key,
            });

            ResponseUtil.success(
                res,
                {
                    documentId: result.document.id,
                    uploadUrl,
                    s3Key,
                },
                201,
            );
        }
        catch (error) {
            logger.error('Error creating agent document', {
                error,
                agentTaskId: agentTask.id,
                organizationId,
            });
            ResponseUtil.error(res, 'Error creating agent document', 500);
        }
    }

    /**
     * Confirm an agent document upload — transitions status from UPLOADING to
     * READY. Called after the agent-service successfully PUTs the file to S3.
     *
     * POST /api/v1/documents/:id/agent-confirm
     * Auth: requireAuth('agent'), loadAuthContext
     */
    static async agentConfirmUpload(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { id } = req.params;
        const { filesize, mimeType, fileHash } = req.body;

        const agentTask = req.agentTask;
        if (!agentTask) {
            ResponseUtil.error(res, 'Agent task context required', 403);
            return;
        }

        try {
            const document = await DocumentService.findDocumentById(id);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            if (document.agentTaskId !== agentTask.id) {
                ResponseUtil.error(
                    res,
                    'Document does not belong to this agent task',
                    403,
                );
                return;
            }

            if (document.source !== 'AGENT') {
                ResponseUtil.error(
                    res,
                    'Only AGENT-sourced documents can be confirmed via this endpoint',
                    400,
                );
                return;
            }

            if (document.status !== 'UPLOADING') {
                ResponseUtil.error(
                    res,
                    `Document is already in ${document.status} status`,
                    409,
                );
                return;
            }

            // Update with final metadata and set READY
            const updateData: Record<string, any> = { status: 'READY' };
            if (filesize !== undefined) updateData.filesize = BigInt(filesize);
            if (mimeType) updateData.mimeType = mimeType;
            if (fileHash) updateData.fileHash = fileHash;

            const updated = await prisma.document.update({
                where: { id },
                data: updateData,
            });

            logger.info('Agent document upload confirmed', {
                documentId: id,
                agentTaskId: agentTask.id,
                status: 'READY',
            });

            ResponseUtil.success(res, {
                documentId: updated.id,
                status: updated.status,
                filename: updated.filename,
            });
        }
        catch (error) {
            logger.error('Error confirming agent document upload', {
                error,
                documentId: id,
                agentTaskId: agentTask.id,
            });
            ResponseUtil.error(
                res,
                'Error confirming agent document upload',
                500,
            );
        }
    }

    /**
     * Shared upload helper — creates document records, generates S3 keys,
     * returns pre-signed upload URLs.
     */
    private static async _handleDocumentUpload(
        params: {
            files: string[];
            organizationId?: string;
            source: DocumentSource;
            ownerType: DocumentOwnerType;
            createdById: string | null;
            triggeredBy: string;
            requestSourceLabel: string;
            skipDuplicateCheck: boolean;
            previousDocumentId?: string;
        },
        res: Response,
    ): Promise<void> {
        const {
            files,
            organizationId,
            source,
            ownerType,
            createdById,
            triggeredBy,
            requestSourceLabel,
            skipDuplicateCheck,
            previousDocumentId,
        } = params;

        try {
            // Derive versioning fields from the previous document, if provided.
            let versioningFields:
                | {
                      versionGroupId: string;
                      version: number;
                      previousVersionId: string;
                  }
                | undefined;

            if (previousDocumentId) {
                const prevDoc = await prisma.document.findUnique({
                    where: { id: previousDocumentId },
                    select: { versionGroupId: true, version: true },
                });

                if (prevDoc) {
                    versioningFields = {
                        versionGroupId: prevDoc.versionGroupId,
                        version: prevDoc.version + 1,
                        previousVersionId: previousDocumentId,
                    };
                }
                else {
                    logger.warn('Previous document not found for versioning', {
                        previousDocumentId,
                    });
                }
            }

            // Generate pre-signed URLS for each file
            // Creates a document and a parent job per file
            // !: Consider p-limit if this becomes a performance issue
            const uploadUrls = await Promise.all(
                files.map(async (filename) => {
                    // Check if document already exists with this filename for this user
                    if (!skipDuplicateCheck && createdById) {
                        const existingDocument =
                            await DocumentService.findDocumentByFilename(
                                filename,
                                createdById,
                            );

                        // If document exists, return existing document info
                        // TODO: Figure out what to do here: versioning, send message to frontend asking to rename, etc
                        if (existingDocument) {
                            logger.info('Document already exists for user', {
                                userId: createdById,
                            });

                            // TODO: If we do want to send access to the document, we need to generate pre-signed access URL
                            return {
                                key: existingDocument.s3Key,
                                documentId: existingDocument.id,
                                existing: true,
                            };
                        }
                    }

                    // Create document record first (s3Key generated after using document ID)
                    // File details will be updated after successful upload
                    const temporaryHash = crypto
                        .createHash('sha256')
                        .update(
                            `${filename}-${organizationId || 'wavv'}-${Date.now()}`,
                        )
                        .digest('hex');

                    const result = await DocumentService.createDocument({
                        filename,
                        originalName: filename,
                        filesize: BigInt(0), // Will be updated after upload
                        mimeType: 'application/octet-stream', // Will be updated after upload
                        fileHash: temporaryHash,
                        createdById: createdById ?? undefined,
                        organizationId,
                        source,
                        ownerType,
                        ...versioningFields,
                    });

                    // Generate S3 key using the document's ID
                    const key = generateS3Key({
                        source,
                        documentId: result.document.id,
                        organizationId,
                        filename,
                    });

                    // Update the document with the generated S3 key
                    await DocumentService.updateDocumentS3Key(
                        result.document.id,
                        key,
                    );

                    const url = await s3Service.getSignedUploadUrl({
                        key,
                        contentType: 'application/octet-stream', // Default content type
                    });

                    // Create a parent job for this file
                    const parentJobResult =
                        await ServiceJobService.createServiceJob({
                            jobName: `Document Upload: ${requestSourceLabel}`,
                            description: `Uploading ${filename} from ${requestSourceLabel} for organization`,
                            triggeredBy,
                            organizationId,
                            documentId: result.document.id,
                        });

                    logger.info('Created parent service job for document', {
                        parentJobId: parentJobResult.job.id,
                        documentId: result.document.id,
                        filename,
                        source: requestSourceLabel,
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
                source: requestSourceLabel,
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

    static async getDocumentByS3Key(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const s3Key = req.query.s3Key as string;

        if (!s3Key) {
            ResponseUtil.error(res, 'S3 key query parameter is required', 400);
            return;
        }

        try {
            const document = await DocumentService.findDocumentByKey(s3Key);

            if (!document) {
                ResponseUtil.error(res, 'Document not found', 404);
                return;
            }

            const PAST_UPLOAD_STATUSES = [
                'PROCESSING',
                'EMBEDDING',
                'READY',
            ] as const;
            const alreadyProcessed = (
                PAST_UPLOAD_STATUSES as readonly string[]
            ).includes(document.status);

            if (alreadyProcessed) {
                ResponseUtil.success(res, {
                    source: document.source,
                    signedS3Url: null,
                    documentId: document.id,
                    organizationId: document.organizationId,
                    sharepointSiteId: document.sharepointSiteId,
                    originalName: document.originalName,
                    status: document.status,
                    alreadyProcessed: true,
                });
                return;
            }

            const signedS3Url = await s3Service.getSignedDownloadUrl({
                key: s3Key,
            });

            ResponseUtil.success(res, {
                source: document.source,
                signedS3Url,
                documentId: document.id,
                organizationId: document.organizationId,
                sharepointSiteId: document.sharepointSiteId,
                originalName: document.originalName,
                status: document.status,
                alreadyProcessed: false,
            });
        }
        catch (error) {
            logger.error('Error fetching document by S3 key', {
                error,
                s3Key,
            });
            ResponseUtil.error(res, 'Error fetching document by S3 key', 500);
        }
    }

    static async getDocumentByOcrS3Key(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const ocrS3Key = req.query.ocrS3Key as string;

        if (!ocrS3Key) {
            ResponseUtil.error(
                res,
                'ocrS3Key query parameter is required',
                400,
            );
            return;
        }

        try {
            const document =
                await DocumentService.findDocumentByOcrS3Key(ocrS3Key);

            if (!document) {
                ResponseUtil.error(
                    res,
                    'Document not found with the provided OCR S3 key',
                    404,
                );
                return;
            }

            const signedS3Url = await s3Service.getSignedDownloadUrl({
                key: ocrS3Key,
            });

            ResponseUtil.success(res, {
                signedS3Url,
                documentId: document.id,
                organizationId: document.organizationId,
                sharepointSiteId: document.sharepointSiteId,
                originalName: document.originalName,
            });
        }
        catch (error) {
            logger.error('Error fetching document by OCR S3 key', {
                error,
                ocrS3Key,
            });
            ResponseUtil.error(
                res,
                'Error fetching document by OCR S3 key',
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
                source: document.source,
                metadata: document.metadata,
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
     * Return a lightweight JSON preview of a spreadsheet file (first 200 rows
     * per sheet).  Parses the file server-side so the client never needs to
     * download the raw binary for previewing.  Results are cached in-memory.
     *
     * GET /api/v1/documents/:id/spreadsheet-preview
     */
    static async getSpreadsheetPreview(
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
                    'Document does not have an S3 file',
                    400,
                );
                return;
            }

            // Only allow spreadsheet MIME types
            const isSpreadsheet =
                document.mimeType?.includes('spreadsheet') ||
                document.mimeType?.includes('excel') ||
                document.mimeType?.includes('csv') ||
                /\.(xlsx|xls|csv)$/i.test(document.originalName ?? '');

            if (!isSpreadsheet) {
                ResponseUtil.error(res, 'Document is not a spreadsheet', 400);
                return;
            }

            // Guard against very large files
            if (
                document.filesize &&
                Number(document.filesize) > MAX_PREVIEW_FILESIZE
            ) {
                ResponseUtil.error(
                    res,
                    'File is too large for server-side preview',
                    413,
                );
                return;
            }

            // Check in-memory cache
            const cached = previewCache.get(id);
            if (cached && Date.now() < cached.expiry) {
                ResponseUtil.success(res, cached.data);
                return;
            }

            // Download file from S3 and parse
            const buffer = await s3Service.getFileBuffer(document.s3Key);
            const workbook = XLSX.read(buffer, { type: 'buffer' });

            const sheets = workbook.SheetNames.map((name) => {
                const ws = workbook.Sheets[name];
                const allRows = XLSX.utils.sheet_to_json<
                    (string | number | boolean | null)[]
                        >(ws, { header: 1, defval: null });
                const rows = allRows.slice(0, MAX_PREVIEW_ROWS);
                const colCount = rows.reduce(
                    (max: number, row: unknown[]) => Math.max(max, row.length),
                    0,
                );
                return { name, rows, colCount };
            });

            const truncated = workbook.SheetNames.some((name) => {
                const ws = workbook.Sheets[name];
                const ref = ws['!ref'];
                if (!ref) return false;
                const range = XLSX.utils.decode_range(ref);
                return range.e.r >= MAX_PREVIEW_ROWS;
            });

            const result = { sheets, truncated };

            // Cache for subsequent requests
            previewCache.set(id, {
                data: result,
                expiry: Date.now() + PREVIEW_TTL_MS,
            });

            ResponseUtil.success(res, result);
        }
        catch (error) {
            if (error instanceof ForbiddenError) {
                throw error;
            }

            logger.error('Error generating spreadsheet preview', {
                error,
                documentId: id,
            });
            ResponseUtil.error(
                res,
                'Error generating spreadsheet preview',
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
                expiresIn: 3600,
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
                expiresIn: 3600,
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
