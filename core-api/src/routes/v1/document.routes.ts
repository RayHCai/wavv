import { Router } from 'express';

import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { optionalAuth } from '@/middleware';

const router = Router();

// Require user authentication for document upload
// TODO: Update with useAuth middleware
router.post(
    '/upload',
    optionalAuth,
    asyncHandler(DocumentController.uploadDocument),
);

export default router;
