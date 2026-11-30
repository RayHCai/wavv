import { Router } from 'express';

import { InternalController } from '@/controllers/internal.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * Internal API routes
 * These endpoints are only accessible by internal services using the SERVICE_SECRET
 */

// Idempotency token endpoints
router.get(
    '/idempotency/:token',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.getIdempotencyToken),
);

router.post(
    '/idempotency',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.storeIdempotencyToken),
);

// Atomic document+job creation endpoint
router.post(
    '/documents/create-with-job',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.createDocumentWithJob),
);

// Batch lookup for SharePoint sync dedup
router.get(
    '/documents/by-sharepoint-site/:sharepointSiteId',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.getDocumentsBySharepointSite),
);

// Signed URL endpoints (for orchestrator / GPU workers)
router.post(
    '/signed-url/upload',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.getSignedUploadUrl),
);

router.post(
    '/signed-url/download',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.getSignedDownloadUrl),
);

router.post(
    '/signed-url/delete-batch',
    authenticate,
    requireAuth('service'),
    asyncHandler(InternalController.deleteBatch),
);

export default router;
