import { Router } from 'express';
import { TaskCommentController } from '@/controllers/task-comment.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireProjectAccess,
    requireProjectNotLocked,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Task Comment CRUD operations
router.get(
    '/:projectId/tasks/:taskId/comments',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskCommentController.getCommentsByTask),
);

router.post(
    '/:projectId/tasks/:taskId/comments',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.createComment),
);

// Specific routes MUST come before general /:id routes
// Resolved status operations
router.patch(
    '/:projectId/tasks/:taskId/comments/:id/resolved',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.setResolvedStatus),
);

// File operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/files',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.linkFiles),
);
router.delete(
    '/:projectId/tasks/:taskId/comments/:id/files/:documentId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.unlinkFile),
);

// Reaction operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/reactions',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.toggleReaction),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:taskId/comments/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskCommentController.getComment),
);

router.patch(
    '/:projectId/tasks/:taskId/comments/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.updateComment),
);

router.delete(
    '/:projectId/tasks/:taskId/comments/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(TaskCommentController.deleteComment),
);

export default router;
