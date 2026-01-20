import { Router } from 'express';

import { SharePointController } from '@/controllers/sharepoint.controller';
import { requireServiceAuth, requireUserAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All SharePoint routes require authentication
router.get(
    '/sites',
    // TODO: Figure this out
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

// Status update routes
router.post(
    '/sites/status/completed',
    requireServiceAuth,
    asyncHandler(SharePointController.markSiteCompleted),
);

router.post(
    '/sites/status/failed',
    requireServiceAuth,
    asyncHandler(SharePointController.markSiteFailed),
);

export default router;
