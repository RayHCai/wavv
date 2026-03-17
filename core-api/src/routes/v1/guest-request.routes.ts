import { Router } from 'express';

import { GuestRequestController } from '@/controllers/guest-request.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireOrgAdmin,
    requireOrgMember,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Create a guest request (any member can request)
router.post(
    '/',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgMember(),
    asyncHandler(GuestRequestController.createGuestRequest),
);

// List guest requests (admin only)
router.get(
    '/',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(GuestRequestController.getGuestRequests),
);

// Get a single guest request
router.get(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(GuestRequestController.getGuestRequest),
);

// Approve a guest request (admin only)
router.patch(
    '/:id/approve',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(GuestRequestController.approveGuestRequest),
);

// Reject a guest request (admin only)
router.patch(
    '/:id/reject',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(GuestRequestController.rejectGuestRequest),
);

export default router;
