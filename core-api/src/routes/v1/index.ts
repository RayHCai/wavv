import { Router } from 'express';
import healthRoutes from './health.routes';
import userRoutes from './user.routes';

const router = Router();

// Health check routes (no /v1 prefix needed as they're at root)
router.use('/', healthRoutes);

// API v1 routes
router.use('/users', userRoutes);

export default router;
