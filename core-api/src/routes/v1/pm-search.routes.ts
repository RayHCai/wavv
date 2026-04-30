import { Router } from 'express';
import { PmSearchController } from '@/controllers/pm-search.controller';
import { authenticate, requireAuth, loadAuthContext } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All PM search routes require user or agent auth + org context
router.use(authenticate, requireAuth('user', 'agent'), loadAuthContext);

// Full-text search across projects, tasks, and comments
router.get('/search', asyncHandler(PmSearchController.search));

// Focused entity fetch by type + ID
router.get('/entity', asyncHandler(PmSearchController.getEntity));

export default router;
