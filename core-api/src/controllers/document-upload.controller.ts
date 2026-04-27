import { Response } from 'express';
import crypto from 'crypto';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';
import { ServiceJobService } from '@/services/service-job.service';
import { prisma } from '@/lib/prisma';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';
import { handleControllerError } from '@/utils/controller-helpers';
import { generateS3Key } from '@/utils/s3-keys';

import { ServiceAuthRequest } from '@/types';
import { DocumentOwnerType, DocumentSource } from '@prisma/client';

export class DocumentUploadController {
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

        await DocumentUploadController._handleDocumentUpload(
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

        await DocumentUploadController._handleDocumentUpload(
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

        // Enforce single-document-per-task constraint.
        // If a previous attempt left a document in UPLOADING status (the
        // agent never confirmed it), delete the orphaned record so this
        // attempt can create a fresh one.  Documents that already reached
        // READY or later are genuinely complete — block with 409.
        const existingDoc = await prisma.document.findUnique({
            where: { agentTaskId: agentTask.id },
        });
        if (existingDoc) {
            if (existingDoc.status === 'UPLOADING') {
                logger.info(
                    'Replacing orphaned UPLOADING document for agent task',
                    {
                        documentId: existingDoc.id,
                        agentTaskId: agentTask.id,
                        s3Key: existingDoc.s3Key,
                    },
                );
                await prisma.document.delete({
                    where: { id: existingDoc.id },
                });
            }
            else {
                ResponseUtil.error(
                    res,
                    'Agent task already has a completed output document',
                    409,
                );
                return;
            }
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
            handleControllerError(res, error, 'generate upload URLs', {
                organizationId,
                source: requestSourceLabel,
            });
        }
    }
}
