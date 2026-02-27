import { Router } from 'express';

import { InternalController } from '@/controllers/internal.controller';
import { requireServiceAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * Internal API routes
 * These endpoints are only accessible by internal services using the SERVICE_SECRET
 */

// Idempotency token endpoints
router.get(
    '/idempotency/:token',
    requireServiceAuth,
    asyncHandler(InternalController.getIdempotencyToken),
);

router.post(
    '/idempotency',
    requireServiceAuth,
    asyncHandler(InternalController.storeIdempotencyToken),
);

// Atomic document+job creation endpoint
router.post(
    '/documents/create-with-job',
    requireServiceAuth,
    asyncHandler(InternalController.createDocumentWithJob),
);

// Signed URL endpoints (for orchestrator / GPU workers)
router.post(
    '/signed-url/upload',
    requireServiceAuth,
    asyncHandler(InternalController.getSignedUploadUrl),
);

router.post(
    '/signed-url/download',
    requireServiceAuth,
    asyncHandler(InternalController.getSignedDownloadUrl),
);

router.post(
    '/signed-url/delete-batch',
    requireServiceAuth,
    asyncHandler(InternalController.deleteBatch),
);

export default router;
