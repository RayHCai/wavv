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

// NOTE: /stats, /organizations, /organizations/:id are handled by superAdmin.routes.ts
// which provides more comprehensive responses for the admin dashboard.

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
