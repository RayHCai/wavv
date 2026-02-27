import { Router } from 'express';

import { UserController } from '@/controllers/user.controller';
import { requireUserAuth, loadAuthContext } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All user routes require authentication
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
router.post(
    '/me/join-organization',
    requireUserAuth,
    asyncHandler(UserController.joinOrganization),
);
router.post(
    '/me/abandon-onboarding',
    requireUserAuth,
    asyncHandler(UserController.abandonOnboarding),
);

export default router;
