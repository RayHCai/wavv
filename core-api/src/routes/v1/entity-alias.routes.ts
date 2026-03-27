import { Router } from 'express';

import { EntityAliasController } from '@/controllers/entity-alias.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { authenticate, requireAuth } from '@/middleware';

const router = Router();

// Fetch alias by exact match (service auth — used during ingestion)
router.get(
    '/fetch',
    authenticate,
    requireAuth('service'),
    asyncHandler(EntityAliasController.fetchByAlias),
);

// Fuzzy match alias (service auth — fallback when exact match fails)
router.get(
    '/match',
    authenticate,
    requireAuth('service'),
    asyncHandler(EntityAliasController.matchAlias),
);

// Create a new alias (service auth — insert with resolved or new entity ID)
router.post(
    '/',
    authenticate,
    requireAuth('service'),
    asyncHandler(EntityAliasController.createAlias),
);

export default router;
