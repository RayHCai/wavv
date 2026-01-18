import { Router } from 'express';
import { TaskCommentController } from '../../controllers/task-comment.controller';
import { requireUserAuth } from '../../middleware/auth';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Task Comment CRUD operations
router.get(
    '/:projectId/tasks/:taskId/comments',
    requireUserAuth,
    asyncHandler(TaskCommentController.getCommentsByTask),
);
router.post(
    '/:projectId/tasks/:taskId/comments',
    requireUserAuth,
    asyncHandler(TaskCommentController.createComment),
);

// Specific routes MUST come before general /:id routes
// Resolved status operations
router.patch(
    '/:projectId/tasks/:taskId/comments/:id/resolved',
    requireUserAuth,
    asyncHandler(TaskCommentController.setResolvedStatus),
);

// File operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/files',
    requireUserAuth,
    asyncHandler(TaskCommentController.linkFiles),
);
router.delete(
    '/:projectId/tasks/:taskId/comments/:id/files/:documentId',
    requireUserAuth,
    asyncHandler(TaskCommentController.unlinkFile),
);

// Reaction operations
router.post(
    '/:projectId/tasks/:taskId/comments/:id/reactions',
    requireUserAuth,
    asyncHandler(TaskCommentController.toggleReaction),
);

// General /:id routes come last
router.get(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    asyncHandler(TaskCommentController.getComment),
);
router.patch(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    asyncHandler(TaskCommentController.updateComment),
);
router.delete(
    '/:projectId/tasks/:taskId/comments/:id',
    requireUserAuth,
    asyncHandler(TaskCommentController.deleteComment),
);

export default router;
