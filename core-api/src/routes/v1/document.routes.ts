import { Router } from 'express';

import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import {
    requireUserAuth,
    requireServiceAuth,
    loadAuthContext,
    requirePermission,
} from '@/middleware';

const router = Router();

// Create a document directly (supports documents from SharePoint or other sources)
router.post(
    '/create-document',
    requireServiceAuth,
    asyncHandler(DocumentController.createDocument),
);

// Require user authentication for document upload
router.post(
    '/upload',
    requireUserAuth,
    asyncHandler(DocumentController.uploadDocument),
);

// Service routes for orchestrator
router.post(
    '/process',
    requireServiceAuth,
    asyncHandler(DocumentController.setDocumentProcessing),
);

router.post(
    '/complete',
    requireServiceAuth,
    asyncHandler(DocumentController.setDocumentComplete),
);

router.post(
    '/download-url',
    requireServiceAuth,
    asyncHandler(DocumentController.getDocumentDownloadUrl),
);

router.post(
    '/ocr-download-url',
    requireServiceAuth,
    asyncHandler(DocumentController.getOcrDocumentDownloadUrl),
);

router.post(
    '/:id/mark-deleted',
    requireServiceAuth,
    asyncHandler(DocumentController.markDocumentDeleted),
);

// Update document status (service auth - for reconciliation scripts)
router.patch(
    '/:id/status',
    requireServiceAuth,
    asyncHandler(DocumentController.updateDocumentStatus),
);

// Re-embed a document (requires user auth and ORG_EDIT permission)
router.post(
    '/:id/reembed',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(DocumentController.reEmbedDocument),
);

// Re-process a document with Docling (requires user auth and ORG_EDIT permission)
router.post(
    '/:id/reprocess',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(DocumentController.reProcessDocument),
);

// Delete a document (requires user auth and ORG_EDIT permission)
router.post(
    '/:id/delete',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(DocumentController.deleteDocument),
);

// Get all documents for an organization (requires user auth and ORG_VIEW permission)
router.get(
    '/organization/:organizationId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_VIEW', {
        resourceType: 'organization',
        resourceIdParam: 'organizationId',
    }),
    asyncHandler(DocumentController.getOrganizationDocuments),
);

// Get a document by ID (requires user auth and ORG_VIEW permission)
router.get(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(DocumentController.getDocumentById),
);

export default router;
