import { Router } from 'express';

import { UserController } from '@/controllers/user.controller';
import { requireUserAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All user routes require authentication
router.get('/me', requireUserAuth, asyncHandler(UserController.getMe));
router.patch('/me', requireUserAuth, asyncHandler(UserController.updateMe));
router.post(
    '/me/complete-onboarding',
    requireUserAuth,
    asyncHandler(UserController.completeOnboarding),
);

export default router;
