import { Router } from 'express';

import { SharePointController } from '@/controllers/sharepoint.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All SharePoint routes require authentication
router.get(
    '/sites',
    authenticate,
    requireAuth('user'),
    asyncHandler(SharePointController.getSites),
);

router.post(
    '/sites/selected',
    authenticate,
    requireAuth('user'),
    asyncHandler(SharePointController.saveSelectedSites),
);

router.get(
    '/sites/selected',
    authenticate,
    requireAuth('user'),
    asyncHandler(SharePointController.getSelectedSites),
);

// Service-to-service route to get site by ID
router.get(
    '/sites/:siteId',
    authenticate,
    requireAuth('service'),
    asyncHandler(SharePointController.getSiteById),
);

export default router;
