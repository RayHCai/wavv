import { Router } from 'express';

import { WorkspaceController } from '@/controllers/workspace.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireWorkspaceAccess,
    requireOrgMember,
    resolveWorkspaceParam,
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
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('guest', 'id'),
    asyncHandler(WorkspaceController.getWorkspace),
);
router.patch(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('member', 'id'),
    asyncHandler(WorkspaceController.updateWorkspace),
);
router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('full', 'id'),
    asyncHandler(WorkspaceController.deleteWorkspace),
);

// Action history
router.get(
    '/:id/actions',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('guest', 'id'),
    asyncHandler(ActionController.getWorkspaceActions),
);

// Member management
router.post(
    '/:id/members',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('full', 'id'),
    asyncHandler(WorkspaceController.addMember),
);
router.delete(
    '/:id/members/:userId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('full', 'id'),
    asyncHandler(WorkspaceController.removeMember),
);

// Reorder workspace
router.patch(
    '/:id/reorder',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('id'),
    requireWorkspaceAccess('member', 'id'),
    asyncHandler(WorkspaceController.reorderWorkspace),
);

export default router;
