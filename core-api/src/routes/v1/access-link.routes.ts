import { Router } from 'express';

import { AccessLinkController } from '@/controllers/access-link.controller';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Public routes (no authentication required)

// Get access link by ID
router.get('/:linkId', asyncHandler(AccessLinkController.getAccessLink));

// Accept access link (handles both guest and member types)
router.post(
    '/:linkId/accept',
    asyncHandler(AccessLinkController.acceptAccessLink),
);

export default router;
