import { Router } from 'express';

import { SharePointController } from '@/controllers/sharepoint.controller';
import { requireUserAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All SharePoint routes require authentication
router.get(
    '/sites',
    requireUserAuth,
    asyncHandler(SharePointController.getSites),
);

export default router;
