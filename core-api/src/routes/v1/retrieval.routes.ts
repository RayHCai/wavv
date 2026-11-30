import { Router } from 'express';
import { RetrievalController } from '@/controllers/retrieval.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * POST /api/v1/retrieve/internal
 *
 * RAG retrieval against the internal collection (TaxDocuments — client-
 * uploaded tax returns, workpapers, correspondence).
 * Agent-scoped token auth only.
 */
router.post(
    '/internal',
    authenticate,
    requireAuth('agent'),
    asyncHandler(RetrievalController.retrieveInternal),
);

/**
 * POST /api/v1/retrieve/external
 *
 * RAG retrieval against the external collection (TaxLibrary — tax
 * regulations, IRC guidance, reference materials).
 * Agent-scoped token auth only.
 */
router.post(
    '/external',
    authenticate,
    requireAuth('agent'),
    asyncHandler(RetrievalController.retrieveExternal),
);

export default router;
