import { Router } from 'express';

import healthRoutes from './health.routes';
import documentRoutes from './document.routes';

const router = Router();

// Health check routes (no /v1 prefix needed as they're at root)
router.use('/', healthRoutes);

// API v1 routes
router.use('/documents', documentRoutes);

export default router;
