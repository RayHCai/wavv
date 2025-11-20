import { Router } from 'express';

import { HealthController } from '@/controllers/health.controller';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

router.get('/health', asyncHandler(HealthController.check));
router.get('/ready', asyncHandler(HealthController.ready));

export default router;
