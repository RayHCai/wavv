import { Router } from 'express';
import { ProjectController } from '../../controllers/project.controller';
import { CategoryController } from '../../controllers/category.controller';
import { requireUserAuth, requireAdminUserAuth } from '../../middleware/auth';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Get projects by workspace
router.get(
    '/workspace/:workspaceId',
    requireUserAuth,
    asyncHandler(ProjectController.getProjectsByWorkspace),
);

// Project CRUD operations
router.post(
    '/',
    requireAdminUserAuth,
    asyncHandler(ProjectController.createProject),
);
router.get('/:id', requireUserAuth, asyncHandler(ProjectController.getProject));
router.patch(
    '/:id',
    requireAdminUserAuth,
    asyncHandler(ProjectController.updateProject),
);
router.delete(
    '/:id',
    requireAdminUserAuth,
    asyncHandler(ProjectController.deleteProject),
);

// Owner management
router.post(
    '/:id/owners',
    requireAdminUserAuth,
    asyncHandler(ProjectController.addOwner),
);
router.delete(
    '/:id/owners/:userId',
    requireAdminUserAuth,
    asyncHandler(ProjectController.removeOwner),
);

// Member management
router.post(
    '/:id/members',
    requireAdminUserAuth,
    asyncHandler(ProjectController.addMember),
);
router.delete(
    '/:id/members/:userId',
    requireAdminUserAuth,
    asyncHandler(ProjectController.removeMember),
);

// Category management
router.get(
    '/:projectId/categories',
    requireUserAuth,
    asyncHandler(CategoryController.getCategoriesByProject),
);
router.post(
    '/:projectId/categories',
    requireAdminUserAuth,
    asyncHandler(CategoryController.createCategory),
);
router.patch(
    '/:projectId/categories/:id',
    requireAdminUserAuth,
    asyncHandler(CategoryController.updateCategory),
);
router.delete(
    '/:projectId/categories/:id',
    requireAdminUserAuth,
    asyncHandler(CategoryController.deleteCategory),
);

export default router;
