import { Router } from 'express';

import { UserController } from '@/controllers/user.controller';
import { requireUserAuth, loadAuthContext } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Create a new user (requires clerkId in body)
router.post('/', asyncHandler(UserController.createUser));

// Trigger SharePoint ingestion (requires clerkId in body)
router.post(
    '/ingest-sharepoint',
    asyncHandler(UserController.ingestSharePoint),
);

// All other user routes require authentication
router.get(
    '/me',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(UserController.getMe),
);
router.patch('/me', requireUserAuth, asyncHandler(UserController.updateMe));
router.post(
    '/me/complete-onboarding',
    requireUserAuth,
    asyncHandler(UserController.completeOnboarding),
);

export default router;
