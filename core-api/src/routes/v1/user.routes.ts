import { Router } from 'express';

import { UserController } from '@/controllers/user.controller';
import { authenticate, requireAuth, loadAuthContext } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All user routes require authentication
router.get(
    '/me',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(UserController.getMe),
);
router.patch(
    '/me',
    authenticate,
    requireAuth('user'),
    asyncHandler(UserController.updateMe),
);
router.post(
    '/me/complete-onboarding',
    authenticate,
    requireAuth('user'),
    asyncHandler(UserController.completeOnboarding),
);
router.post(
    '/me/join-organization',
    authenticate,
    requireAuth('user'),
    asyncHandler(UserController.joinOrganization),
);
router.post(
    '/me/abandon-onboarding',
    authenticate,
    requireAuth('user'),
    asyncHandler(UserController.abandonOnboarding),
);

export default router;
