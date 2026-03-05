import { Router } from 'express';
import { TaskController } from '@/controllers/task.controller';
import { ApprovalController } from '@/controllers/approval.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Task CRUD operations
router.get(
    '/:projectId/tasks',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskController.getTasksByProject),
);

router.post(
    '/:projectId/tasks',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.createTask),
);

// Approval workflow operations (must come before generic /:id routes)
router.post(
    '/:projectId/tasks/:id/submit',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(ApprovalController.submitTask),
);

router.post(
    '/:projectId/tasks/:id/reject',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(ApprovalController.rejectTask),
);

router.post(
    '/:projectId/tasks/:id/reopen',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(ApprovalController.reopenTask),
);

// Bulk reorder tasks
router.patch(
    '/:projectId/tasks/reorder',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.reorderTasks),
);

// Specific routes MUST come before general /:id routes
// Copy task operation
router.post(
    '/:projectId/tasks/:id/copy',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.copyTask),
);

// Due date operations
router.patch(
    '/:projectId/tasks/:id/due-date',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.changeDueDate),
);

// Action history
router.get(
    '/:projectId/tasks/:taskId/actions',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(ActionController.getTaskActions),
);

// File operations
router.post(
    '/:projectId/tasks/:id/files',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.attachFile),
);

router.delete(
    '/:projectId/tasks/:id/files/:documentId',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.removeFile),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskController.getTask),
);

router.patch(
    '/:projectId/tasks/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskController.updateTask),
);

router.delete(
    '/:projectId/tasks/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'projectId'),
    asyncHandler(TaskController.deleteTask),
);

export default router;
