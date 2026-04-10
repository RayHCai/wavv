import { Router } from 'express';
import { RetrievalController } from '@/controllers/retrieval.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * POST /api/v1/retrieve
 *
 * Service-to-service RAG retrieval endpoint. The agent runtime (or any other
 * internal service) posts a query here; core-api forwards it to the worker's
 * `/retrieve` pipeline and returns the full result payload.
 *
 * Not exposed to end users — `requireAuth('service')` enforces
 * `X-Service-Secret` / service-token auth only.
 */
router.post(
    '/',
    authenticate,
    requireAuth('service'),
    asyncHandler(RetrievalController.retrieve),
);

export default router;
