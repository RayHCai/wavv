import { Router } from 'express';

import { SidebarController } from '@/controllers/sidebar.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Get unified sidebar items
router.get(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(SidebarController.getSidebarItems),
);

// Batch reorder top-level sidebar items
router.patch(
    '/reorder',
    authenticate,
    requireAuth('user'),
    asyncHandler(SidebarController.reorderTopLevel),
);

// Batch reorder projects within a workspace
router.patch(
    '/workspaces/:id/reorder-projects',
    authenticate,
    requireAuth('user'),
    asyncHandler(SidebarController.reorderWorkspaceProjects),
);

// Move project between containers
router.post(
    '/move-project',
    authenticate,
    requireAuth('user'),
    asyncHandler(SidebarController.moveProject),
);

export default router;
