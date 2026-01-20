import { Router } from 'express';

import { AccessLinkController } from '@/controllers/access-link.controller';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Public routes (no authentication required)

// Get access link by ID
router.get('/:linkId', asyncHandler(AccessLinkController.getAccessLink));

// Accept guest access link
router.post(
    '/:linkId/accept/guest',
    asyncHandler(AccessLinkController.acceptGuestAccessLink),
);

// Accept member access link
router.post(
    '/:linkId/accept/member',
    asyncHandler(AccessLinkController.acceptMemberAccessLink),
);

// Complete account creation
router.post(
    '/complete-account',
    asyncHandler(AccessLinkController.completeAccountCreation),
);

export default router;
