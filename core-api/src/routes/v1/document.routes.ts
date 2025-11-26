import { Router } from 'express';

import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { optionalAuth, requireServiceAuth } from '@/middleware';

const router = Router();

// Require user authentication for document upload
// TODO: Update with useAuth middleware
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
    '/set-extracted',
    requireServiceAuth,
    asyncHandler(DocumentController.setDocumentExtractedText),
);

export default router;
