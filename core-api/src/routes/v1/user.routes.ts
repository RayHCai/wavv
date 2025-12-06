import { Router } from 'express';

import { UserController } from '@/controllers/user.controller';
import { requireUserAuth } from '@/middleware';

const router = Router();

// All user routes require authentication
router.get('/me', requireUserAuth, UserController.getMe);
router.patch('/me', requireUserAuth, UserController.updateMe);

export default router;
