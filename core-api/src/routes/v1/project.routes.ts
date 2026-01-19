import { Router } from 'express';
import { ProjectController } from '../../controllers/project.controller';
import { CategoryController } from '../../controllers/category.controller';
import { requireUserAuth, loadAuthContext } from '../../middleware/auth';
import { requirePermission } from '../../middleware/permissions';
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
    requireUserAuth,
    asyncHandler(ProjectController.createProject),
);
router.get(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_VIEW', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.getProject),
);
router.patch(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.updateProject),
);
router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_DELETE', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.deleteProject),
);

// Owner management
router.post(
    '/:id/owners',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.addOwner),
);
router.delete(
    '/:id/owners/:userId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.removeOwner),
);

// Member management
router.post(
    '/:id/members',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.addMember),
);
router.delete(
    '/:id/members/:userId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.removeMember),
);

// Category management
router.get(
    '/:projectId/categories',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CategoryController.getCategoriesByProject),
);

router.post(
    '/:projectId/categories',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CategoryController.createCategory),
);

router.patch(
    '/:projectId/categories/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CategoryController.updateCategory),
);

router.delete(
    '/:projectId/categories/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CategoryController.deleteCategory),
);

export default router;
