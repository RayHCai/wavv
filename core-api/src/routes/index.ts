import { Router } from 'express';
import v1Routes from './v1';

const router = Router();

// API versioning
router.use('/v1', v1Routes);

// You can add v2, v3, etc. as your API evolves
// router.use('/v2', v2Routes);

export default router;
