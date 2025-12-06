import { Router } from 'express';

import { InternalAuthController } from '@/controllers/internal-auth.controller';
import { requireServiceAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * Internal authentication routes
 * These endpoints are only accessible by internal services using the SERVICE_SECRET
 */

// Exchange refresh token for SharePoint access token
router.post(
    '/sharepoint-token',
    requireServiceAuth,
    asyncHandler(InternalAuthController.getSharePointToken),
);

export default router;
