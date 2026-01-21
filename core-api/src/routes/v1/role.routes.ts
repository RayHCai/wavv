import { Router } from 'express';

import { RoleController } from '@/controllers/role.controller';
import { requireUserAuth, loadAuthContext } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All role routes require authentication

// Get all permissions (for use in role creation/editing)
router.get(
    '/permissions',
    requireUserAuth,
    asyncHandler(RoleController.getAllPermissions),
);

// Get all roles
router.get('/', requireUserAuth, asyncHandler(RoleController.getAllRoles));

// Get a specific role
router.get('/:id', requireUserAuth, asyncHandler(RoleController.getRole));

// Create a new role (requires ORG_EDIT or PROJECT_EDIT depending on permissions)
router.post(
    '/',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(RoleController.createRole),
);

// Update a role (requires ORG_EDIT or PROJECT_EDIT depending on permissions)
router.patch(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(RoleController.updateRole),
);

// Delete a role (requires ORG_EDIT or PROJECT_EDIT depending on permissions)
router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(RoleController.deleteRole),
);

export default router;
