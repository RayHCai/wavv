import { Router } from 'express';
import { TaskController } from '../../controllers/task.controller';
import { ApprovalController } from '../../controllers/approval.controller';
import { requireUserAuth, loadAuthContext } from '../../middleware/auth';
import { requirePermission } from '../../middleware/permissions';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Task CRUD operations
router.get(
    '/:projectId/tasks',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.getTasksByProject),
);

router.post(
    '/:projectId/tasks',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_CREATE', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.createTask),
);

// Approval workflow operations (must come before generic /:id routes)
router.post(
    '/:projectId/tasks/:id/submit',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(ApprovalController.submitTask),
);

router.post(
    '/:projectId/tasks/:id/reject',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(ApprovalController.rejectTask),
);

router.post(
    '/:projectId/tasks/:id/reopen',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(ApprovalController.reopenTask),
);

// Specific routes MUST come before general /:id routes
// Copy task operation
router.post(
    '/:projectId/tasks/:id/copy',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_CREATE', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.copyTask),
);

// Due date operations
router.patch(
    '/:projectId/tasks/:id/due-date',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.changeDueDate),
);

// File operations
router.post(
    '/:projectId/tasks/:id/files',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.attachFile),
);

router.delete(
    '/:projectId/tasks/:id/files/:documentId',
    requireUserAuth,
    loadAuthContext,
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
    loadAuthContext,
    requirePermission('TASK_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.getTask),
);

router.patch(
    '/:projectId/tasks/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.updateTask),
);

router.delete(
    '/:projectId/tasks/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_DELETE', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskController.deleteTask),
);

export default router;
