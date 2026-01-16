import { Router } from 'express';

import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { optionalAuth, requireServiceAuth } from '@/middleware';

const router = Router();

// Create a document directly (supports documents from SharePoint or other sources)
router.post(
    '/create-document',
    requireServiceAuth,
    asyncHandler(DocumentController.createDocument),
);

// TODO: Update with proper auth
// Require user authentication for document upload
router.post(
    '/upload',
    optionalAuth,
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

// TODO: Create a new route to set the document as completed and then delete the S3 file
// TODO: send message to worker complete queue to delete, if it's a sharepoint uploaded file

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

export default router;
