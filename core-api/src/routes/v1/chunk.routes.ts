import { Router } from 'express';

import { ChunkController } from '@/controllers/chunk.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { authenticate, requireAuth, loadAuthContext } from '@/middleware';

const router = Router();

// Get a single chunk by ID (user or agent auth)
router.get(
    '/:chunkId',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    asyncHandler(ChunkController.getChunkById),
);

export default router;
