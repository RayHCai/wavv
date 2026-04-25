import { Response } from 'express';

import { s3Service } from '@/services/s3.service';
import { DocumentService } from '@/services/document.service';

import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ForbiddenError } from '@/utils/errors';

import * as XLSX from 'xlsx';

import { ServiceAuthRequest } from '@/types';

/** In-memory cache for spreadsheet previews (documentId -> { data, expiry }) */
const previewCache = new Map<
    string,
    { data: Record<string, unknown>; expiry: number }
>();
const PREVIEW_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_PREVIEW_FILESIZE = 50 * 1024 * 1024; // 50 MB
const MAX_PREVIEW_ROWS = 200;
const DEFAULT_SIGNED_URL_EXPIRY = 3600;

export class DocumentPreviewController {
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
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
            });

            ResponseUtil.success(res, {
                signedS3Url: downloadUrl,
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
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
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
            });

            ResponseUtil.success(res, {
                signedS3Url: downloadUrl,
                expiresIn: DEFAULT_SIGNED_URL_EXPIRY,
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
}
