import { Router } from 'express';

import { SignupRequestController } from '@/controllers/signup-request.controller';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Public route - no authentication required
router.post('/', asyncHandler(SignupRequestController.createSignupRequest));

export default router;
