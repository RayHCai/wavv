import { Router } from 'express';

import { WorkspaceController } from '@/controllers/workspace.controller';
import { requireUserAuth, requireAdminUserAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All workspace routes require authentication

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
    asyncHandler(WorkspaceController.getWorkspace),
);
router.patch(
    '/:id',
    requireAdminUserAuth,
    asyncHandler(WorkspaceController.updateWorkspace),
);
router.delete(
    '/:id',
    requireAdminUserAuth,
    asyncHandler(WorkspaceController.deleteWorkspace),
);

// Member management
router.post(
    '/:id/members',
    requireAdminUserAuth,
    asyncHandler(WorkspaceController.addMember),
);
router.delete(
    '/:id/members/:userId',
    requireAdminUserAuth,
    asyncHandler(WorkspaceController.removeMember),
);

// Owner management
router.post(
    '/:id/owners',
    requireAdminUserAuth,
    asyncHandler(WorkspaceController.addOwner),
);
router.delete(
    '/:id/owners/:userId',
    requireAdminUserAuth,
    asyncHandler(WorkspaceController.removeOwner),
);

export default router;
