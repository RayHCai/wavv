import { Router } from 'express';

import { WorkspaceController } from '@/controllers/workspace.controller';
import { requireUserAuth } from '@/middleware';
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
    asyncHandler(WorkspaceController.getWorkspace),
);
router.patch(
    '/:id',
    requireUserAuth,
    asyncHandler(WorkspaceController.updateWorkspace),
);
router.delete(
    '/:id',
    requireUserAuth,
    asyncHandler(WorkspaceController.deleteWorkspace),
);

// Member management
router.post(
    '/:id/members',
    requireUserAuth,
    asyncHandler(WorkspaceController.addMember),
);
router.delete(
    '/:id/members/:userId',
    requireUserAuth,
    asyncHandler(WorkspaceController.removeMember),
);

// Owner management
router.post(
    '/:id/owners',
    requireUserAuth,
    asyncHandler(WorkspaceController.addOwner),
);
router.delete(
    '/:id/owners/:userId',
    requireUserAuth,
    asyncHandler(WorkspaceController.removeOwner),
);

// Reorder workspace
router.patch(
    '/:id/reorder',
    requireUserAuth,
    asyncHandler(WorkspaceController.reorderWorkspace),
);

export default router;
