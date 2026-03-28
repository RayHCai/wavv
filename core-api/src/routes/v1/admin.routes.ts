import { Router } from 'express';
import { AdminController } from '@/controllers/admin.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireSuperAdmin,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All admin routes require user auth + super-admin check
const adminMiddleware = [
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireSuperAdmin(),
];

// Check if the current user has admin access (before the super-admin guard)
router.get(
    '/check',
    authenticate,
    requireAuth('user'),
    asyncHandler(AdminController.checkAccess),
);

// Dashboard stats
router.get(
    '/stats',
    ...adminMiddleware,
    asyncHandler(AdminController.getDashboardStats),
);

// Organization search and detail
router.get(
    '/organizations',
    ...adminMiddleware,
    asyncHandler(AdminController.searchOrganizations),
);

router.get(
    '/organizations/:id',
    ...adminMiddleware,
    asyncHandler(AdminController.getOrganizationDetail),
);

// User search
router.get(
    '/users',
    ...adminMiddleware,
    asyncHandler(AdminController.searchUsers),
);

// Document search
router.get(
    '/documents',
    ...adminMiddleware,
    asyncHandler(AdminController.searchDocuments),
);

// Document deletion (super-admin only)
router.delete(
    '/documents/:id',
    ...adminMiddleware,
    asyncHandler(AdminController.deleteDocument),
);

export default router;
