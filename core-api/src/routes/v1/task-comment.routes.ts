import { Router } from 'express';
import { TaskCommentController } from '../../controllers/task-comment.controller';
import { requireUserAuth, loadAuthContext } from '../../middleware/auth';
import { requirePermission } from '../../middleware/permissions';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Task Comment CRUD operations
router.get(
    '/:projectId/tasks/:taskId/comments',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.getCommentsByTask),
);

router.post(
    '/:projectId/tasks/:taskId/comments',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.createComment),
);

// Specific routes MUST come before general /:id routes
// Resolved status operations
router.patch(
    '/:projectId/tasks/:taskId/comments/:id/resolved',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.setResolvedStatus),
);

// File operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/files',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.linkFiles),
);
router.delete(
    '/:projectId/tasks/:taskId/comments/:id/files/:documentId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.unlinkFile),
);

// Reaction operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/reactions',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.toggleReaction),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.getComment),
);

router.patch(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.updateComment),
);

router.delete(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('TASK_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(TaskCommentController.deleteComment),
);

export default router;
