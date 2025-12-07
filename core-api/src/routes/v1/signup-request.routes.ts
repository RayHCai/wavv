import { Router } from 'express';

import { SignUpRequestController } from '@/controllers/signup-request.controller';
import { requireUserAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Public endpoint - no auth required
router.post('/', asyncHandler(SignUpRequestController.createRequest));

// Admin endpoints - require authentication
router.get(
    '/',
    requireUserAuth,
    asyncHandler(SignUpRequestController.getAllRequests),
);

router.patch(
    '/:id/status',
    requireUserAuth,
    asyncHandler(SignUpRequestController.updateRequestStatus),
);

export default router;
