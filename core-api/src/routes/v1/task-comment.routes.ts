import { Router } from 'express';
import { TaskCommentController } from '@/controllers/task-comment.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Task Comment CRUD operations
router.get(
    '/:projectId/tasks/:taskId/comments',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskCommentController.getCommentsByTask),
);

router.post(
    '/:projectId/tasks/:taskId/comments',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.createComment),
);

// Specific routes MUST come before general /:id routes
// Resolved status operations
router.patch(
    '/:projectId/tasks/:taskId/comments/:id/resolved',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.setResolvedStatus),
);

// File operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/files',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.linkFiles),
);
router.delete(
    '/:projectId/tasks/:taskId/comments/:id/files/:documentId',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.unlinkFile),
);

// Reaction operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/reactions',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.toggleReaction),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(TaskCommentController.getComment),
);

router.patch(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.updateComment),
);

router.delete(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(TaskCommentController.deleteComment),
);

export default router;
