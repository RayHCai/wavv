import { Router } from 'express';
import { TaskController } from '../../controllers/task.controller';
import { requireUserAuth } from '../../middleware/auth';
import { requirePermission } from '../../middleware/permissions';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Task CRUD operations
router.get(
    '/:projectId/tasks',
    requireUserAuth,
    requirePermission('TASK_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.getTasksByProject),
);

router.post(
    '/:projectId/tasks',
    requireUserAuth,
    requirePermission('TASK_CREATE', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.createTask),
);

// Specific routes MUST come before general /:id routes
// Status operations
router.patch(
    '/:projectId/tasks/:id/status',
    requireUserAuth,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.changeStatus),
);

// Due date operations
router.patch(
    '/:projectId/tasks/:id/due-date',
    requireUserAuth,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.changeDueDate),
);

// Category operations
router.patch(
    '/:projectId/tasks/:id/category',
    requireUserAuth,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.moveTaskToCategory),
);

// File operations
router.post(
    '/:projectId/tasks/:id/files',
    requireUserAuth,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.attachFile),
);

router.delete(
    '/:projectId/tasks/:id/files/:documentId',
    requireUserAuth,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.removeFile),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:id',
    requireUserAuth,
    requirePermission('TASK_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.getTask),
);

router.patch(
    '/:projectId/tasks/:id',
    requireUserAuth,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.updateTask),
);

router.delete(
    '/:projectId/tasks/:id',
    requireUserAuth,
    requirePermission('TASK_DELETE', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.deleteTask),
);

export default router;
