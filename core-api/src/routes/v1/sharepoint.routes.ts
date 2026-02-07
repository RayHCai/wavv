import { Router } from 'express';

import { SharePointController } from '@/controllers/sharepoint.controller';
import { requireUserAuth, requireServiceAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All SharePoint routes require authentication
router.get(
    '/sites',
    requireUserAuth,
    asyncHandler(SharePointController.getSites),
);

router.post(
    '/sites/selected',
    requireUserAuth,
    asyncHandler(SharePointController.saveSelectedSites),
);

router.get(
    '/sites/selected',
    requireUserAuth,
    asyncHandler(SharePointController.getSelectedSites),
);

// Service-to-service route to get site by ID
router.get(
    '/sites/:siteId',
    requireServiceAuth,
    asyncHandler(SharePointController.getSiteById),
);

export default router;
