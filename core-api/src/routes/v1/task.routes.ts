import { Router } from 'express';
import { TaskController } from '../../controllers/task.controller';
import { requireUserAuth, requireAdminUserAuth } from '../../middleware/auth';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Task CRUD operations
router.get(
    '/:projectId/tasks',
    requireUserAuth,
    asyncHandler(TaskController.getTasksByProject),
);
router.post(
    '/:projectId/tasks',
    requireUserAuth,
    asyncHandler(TaskController.createTask),
);

// Specific routes MUST come before general /:id routes
// Status operations
router.patch(
    '/:projectId/tasks/:id/status',
    requireUserAuth,
    asyncHandler(TaskController.changeStatus),
);

// Due date operations
router.patch(
    '/:projectId/tasks/:id/due-date',
    requireUserAuth,
    asyncHandler(TaskController.changeDueDate),
);

// Category operations
router.patch(
    '/:projectId/tasks/:id/category',
    requireUserAuth,
    asyncHandler(TaskController.moveTaskToCategory),
);

// File operations
router.post(
    '/:projectId/tasks/:id/files',
    requireUserAuth,
    asyncHandler(TaskController.attachFile),
);
router.delete(
    '/:projectId/tasks/:id/files/:documentId',
    requireUserAuth,
    asyncHandler(TaskController.removeFile),
);

// Preparer management
router.post(
    '/:projectId/tasks/:id/preparers',
    requireAdminUserAuth,
    asyncHandler(TaskController.addPreparer),
);
router.delete(
    '/:projectId/tasks/:id/preparers/:userId',
    requireAdminUserAuth,
    asyncHandler(TaskController.removePreparer),
);

// Reviewer management
router.post(
    '/:projectId/tasks/:id/reviewers',
    requireAdminUserAuth,
    asyncHandler(TaskController.addReviewer),
);
router.delete(
    '/:projectId/tasks/:id/reviewers/:userId',
    requireAdminUserAuth,
    asyncHandler(TaskController.removeReviewer),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:id',
    requireUserAuth,
    asyncHandler(TaskController.getTask),
);
router.patch(
    '/:projectId/tasks/:id',
    requireUserAuth,
    asyncHandler(TaskController.updateTask),
);
router.delete(
    '/:projectId/tasks/:id',
    requireAdminUserAuth,
    asyncHandler(TaskController.deleteTask),
);

export default router;
