import { Router } from 'express';

import { DocumentController } from '@/controllers/document.controller';
import { DocumentUploadController } from '@/controllers/document-upload.controller';
import { DocumentPreviewController } from '@/controllers/document-preview.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { authenticate, requireAuth, loadAuthContext } from '@/middleware';

const router = Router();

// Create a document directly (supports documents from SharePoint or other sources)
router.post(
    '/create-document',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.createDocument),
);

// Require user authentication for document upload
router.post(
    '/upload',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentUploadController.uploadDocument),
);

// Service upload for WAVV-owned documents
router.post(
    '/upload/service',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentUploadController.serviceUploadDocument),
);

// Agent document upload — creates doc record + returns signed upload URL
router.post(
    '/agent-upload',
    authenticate,
    requireAuth('agent'),
    loadAuthContext,
    asyncHandler(DocumentUploadController.agentUploadDocument),
);

// Service routes for orchestrator
router.post(
    '/process',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.setDocumentProcessing),
);

router.post(
    '/complete',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.setDocumentComplete),
);

router.post(
    '/download-url',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentPreviewController.getDocumentDownloadUrl),
);

router.post(
    '/ocr-download-url',
    authenticate,
    requireAuth('service', 'agent'),
    loadAuthContext,
    asyncHandler(DocumentPreviewController.getOcrDocumentDownloadUrl),
);

// Lookup document by S3 key — returns document object with source + signed URL
router.get(
    '/by-s3-key',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentPreviewController.getDocumentByS3Key),
);

// Lookup document by OCR S3 key — returns document object + signed URL
router.get(
    '/by-ocr-s3-key',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentPreviewController.getDocumentByOcrS3Key),
);

// Agent confirms upload completion — transitions UPLOADING → READY
router.post(
    '/:id/agent-confirm',
    authenticate,
    requireAuth('agent'),
    loadAuthContext,
    asyncHandler(DocumentUploadController.agentConfirmUpload),
);

router.post(
    '/:id/mark-deleted',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.markDocumentDeleted),
);

// Mark document as failed with error details (service auth)
router.post(
    '/:id/mark-failed',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.markDocumentFailed),
);

// Check if document can be retried (service auth)
router.get(
    '/:id/can-retry',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.canRetryDocument),
);

// Increment document retry count (service auth)
router.post(
    '/:id/increment-retry',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.incrementRetryCount),
);

// Update document status (service auth - for reconciliation scripts)
router.patch(
    '/:id/status',
    authenticate,
    requireAuth('service'),
    asyncHandler(DocumentController.updateDocumentStatus),
);

// Re-embed a document (requires user auth and org admin)
router.post(
    '/:id/reembed',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentController.reEmbedDocument),
);

// Re-process a document with Docling (requires user auth and org admin)
router.post(
    '/:id/reprocess',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentController.reProcessDocument),
);

// Delete a document (requires user auth and org admin)
router.post(
    '/:id/delete',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentController.deleteDocument),
);

// Get a signed download URL for a document by ID (user or agent auth)
router.get(
    '/:id/download-url',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    asyncHandler(DocumentPreviewController.getDocumentDownloadUrlById),
);

// Server-side spreadsheet preview (first 200 rows, cached)
router.get(
    '/:id/spreadsheet-preview',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentPreviewController.getSpreadsheetPreview),
);

// Get a signed download URL for a document's OCR file by ID (agent auth)
router.get(
    '/:id/ocr-download-url',
    authenticate,
    requireAuth('agent'),
    loadAuthContext,
    asyncHandler(DocumentPreviewController.getOcrDocumentDownloadUrlById),
);

// Search documents within the user's organization
router.get(
    '/search',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentController.searchDocuments),
);

// Get all documents for an organization (requires user auth)
router.get(
    '/organization/:organizationId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentController.getOrganizationDocuments),
);

// Get a document by ID (user or agent auth)
router.get(
    '/:id',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    asyncHandler(DocumentController.getDocumentById),
);

export default router;
