import { Router } from 'express';

import healthRoutes from './health.routes';
import documentRoutes from './document.routes';
import userRoutes from './user.routes';
import connectionRoutes from './connection.routes';

const router = Router();

// Health check routes (no /v1 prefix needed as they're at root)
router.use('/', healthRoutes);

// API v1 routes
router.use('/documents', documentRoutes);
router.use('/users', userRoutes);
router.use('/connections', connectionRoutes);

export default router;
