import { Router } from 'express';
import { DashboardController } from '@/controllers/dashboard.controller';
import { authenticate, requireAuth } from '@/middleware';

const router = Router();

// All routes require authentication
router.use(authenticate, requireAuth('user'));

router.get('/my-tasks', DashboardController.getMyTasks);
router.get('/assigned', DashboardController.getAssignedTasks);
router.get('/recent', DashboardController.getRecentItems);
router.get('/calendar', DashboardController.getCalendarTasks);
router.get('/stats', DashboardController.getStats);

export default router;
