import { Router } from 'express';

import { WorkspaceController } from '@/controllers/workspace.controller';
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

// Member management
router.get(
    '/:id/members',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.getMembers),
);
router.post(
    '/:id/members',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.addMember),
);
router.patch(
    '/:id/members/:userId/role',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.updateMemberRole),
);
router.delete(
    '/:id/members/:userId',
    authenticate,
    requireAuth('user'),
    asyncHandler(WorkspaceController.removeMember),
);

export default router;
