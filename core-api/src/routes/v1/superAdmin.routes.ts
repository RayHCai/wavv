import { Router } from 'express';
import { SuperAdminController } from '@/controllers/superAdmin.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireSuperAdmin,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All super-admin routes require user auth + loadAuthContext + super-admin check
const superAdminMiddleware = [
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireSuperAdmin(),
];

// Platform stats
router.get(
    '/stats',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.getPlatformStats),
);

// Organization management
router.get(
    '/organizations',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.listOrganizations),
);

router.post(
    '/organizations',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.createOrganization),
);

router.get(
    '/organizations/:organizationId',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.getOrganizationDetail),
);

router.patch(
    '/organizations/:organizationId',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.updateOrganization),
);

router.post(
    '/organizations/:organizationId/users',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.addUserToOrganization),
);

// Access link management (super admin can create for any org)
router.post(
    '/organizations/:organizationId/access-links',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.createAccessLink),
);

// Super admin user management
router.get(
    '/admins',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.listSuperAdmins),
);

router.patch(
    '/admins/:userId',
    ...superAdminMiddleware,
    asyncHandler(SuperAdminController.setSuperAdmin),
);

export default router;
