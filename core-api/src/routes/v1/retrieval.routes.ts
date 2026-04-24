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

/**
 * POST /api/v1/retrieve/pm
 *
 * RAG retrieval against the ProjectManagement collection (projects,
 * tasks, comments).
 * Agent-scoped token auth only.
 */
router.post(
    '/pm',
    authenticate,
    requireAuth('agent'),
    asyncHandler(RetrievalController.retrievePm),
);

export default router;
