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
    '/archive',
    requireServiceAuth,
    asyncHandler(DocumentController.archiveDocument),
);

export default router;
