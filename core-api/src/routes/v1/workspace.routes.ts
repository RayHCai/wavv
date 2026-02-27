import { Router } from 'express';

import { WorkspaceController } from '@/controllers/workspace.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Workspace CRUD operations
router.get(
    '/',
    requireUserAuth,
    asyncHandler(WorkspaceController.getUserWorkspaces),
);
router.post(
    '/',
    requireUserAuth,
    asyncHandler(WorkspaceController.createWorkspace),
);
router.get(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('guest', 'id'),
    asyncHandler(WorkspaceController.getWorkspace),
);
router.patch(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('member', 'id'),
    asyncHandler(WorkspaceController.updateWorkspace),
);
router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('full', 'id'),
    asyncHandler(WorkspaceController.deleteWorkspace),
);

// Action history
router.get(
    '/:id/actions',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('guest', 'id'),
    asyncHandler(ActionController.getWorkspaceActions),
);

// Member management
router.post(
    '/:id/members',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('full', 'id'),
    asyncHandler(WorkspaceController.addMember),
);
router.delete(
    '/:id/members/:userId',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('full', 'id'),
    asyncHandler(WorkspaceController.removeMember),
);

// Reorder workspace
router.patch(
    '/:id/reorder',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('member', 'id'),
    asyncHandler(WorkspaceController.reorderWorkspace),
);

export default router;
