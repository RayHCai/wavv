import { Router } from 'express';

import { WorkspaceController } from '@/controllers/workspace.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireOrgMember,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Workspace CRUD operations
router.get(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.getUserWorkspaces),
);
router.post(
    '/',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgMember(),
    asyncHandler(WorkspaceController.createWorkspace),
);
router.get(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.getWorkspace),
);
router.patch(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.updateWorkspace),
);
router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.deleteWorkspace),
);

// Action history
router.get(
    '/:id/actions',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(ActionController.getWorkspaceActions),
);

// Project bookmarks
router.post(
    '/:id/projects',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.addProjectToWorkspace),
);
router.delete(
    '/:id/projects/:projectId',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.removeProjectFromWorkspace),
);

// Reorder workspace
router.patch(
    '/:id/reorder',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.reorderWorkspace),
);

export default router;
