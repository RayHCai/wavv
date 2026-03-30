import { Router } from 'express';
import { TaskController } from '@/controllers/task.controller';
import { ApprovalController } from '@/controllers/approval.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireProjectAccess,
    requireProjectNotLocked,
    requireProjectNotArchived,
    resolveProjectParam,
    resolveTaskParam,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Task CRUD operations
router.get(
    '/:projectId/tasks',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskController.getTasksByProject),
);

router.post(
    '/:projectId/tasks',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.createTask),
);

// Approval workflow operations (must come before generic /:id routes)
router.post(
    '/:projectId/tasks/:id/submit',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    asyncHandler(ApprovalController.submitTask),
);

router.post(
    '/:projectId/tasks/:id/reject',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    asyncHandler(ApprovalController.rejectTask),
);

router.post(
    '/:projectId/tasks/:id/reopen',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    asyncHandler(ApprovalController.reopenTask),
);

// Bulk reorder tasks
router.patch(
    '/:projectId/tasks/reorder',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.reorderTasks),
);

// Specific routes MUST come before general /:id routes
// Copy task operation
router.post(
    '/:projectId/tasks/:id/copy',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.copyTask),
);

// Due date operations
router.patch(
    '/:projectId/tasks/:id/due-date',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.changeDueDate),
);

// Action history
router.get(
    '/:projectId/tasks/:taskId/actions',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('taskId', 'projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(ActionController.getTaskActions),
);

// File operations
router.post(
    '/:projectId/tasks/:id/files',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.attachFile),
);

router.delete(
    '/:projectId/tasks/:id/files/:documentId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.removeFile),
);

// Watch/notify operations
router.post(
    '/:projectId/tasks/:id/watch',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.toggleWatch),
);

router.get(
    '/:projectId/tasks/:id/watch',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskController.getWatchStatus),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:id',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskController.getTask),
);

router.patch(
    '/:projectId/tasks/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.updateTask),
);

router.delete(
    '/:projectId/tasks/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    resolveTaskParam('id', 'projectId'),
    requireProjectAccess('full', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskController.deleteTask),
);

export default router;
