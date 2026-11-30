import { Router } from 'express';

import { OrganizationController } from '@/controllers/organization.controller';
import { AccessLinkController } from '@/controllers/access-link.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireOrgAdmin,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All organization routes require authentication

// Create a new organization
router.post(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(OrganizationController.createOrganization),
);

// Get an organization by ID
router.get(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(OrganizationController.getOrganization),
);

// Rename an organization
router.patch(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.renameOrganization),
);

// Update organization details (industry, size, description)
router.patch(
    '/:id/details',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.updateDetails),
);

// Update organization shell limits
router.patch(
    '/:id/limits',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.updateLimits),
);

// Delete an organization (marks all users as inactive)
router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.deleteOrganization),
);

// Get all members of an organization (any member can view, needed for member picker)
router.get(
    '/:id/members',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(OrganizationController.getMembers),
);

// Remove a user from an organization (marks user as inactive)
router.delete(
    '/:id/users/:userId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.removeUser),
);

// Update a member's role in the organization
router.patch(
    '/:id/users/:userId/role',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.updateMemberRole),
);

// ─── Branding ────────────────────────────────────────────────

// Get organization branding (any member)
router.get(
    '/:organizationId/branding',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(OrganizationController.getBranding),
);

// Update organization branding colors (admin only)
router.patch(
    '/:organizationId/branding',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.updateBranding),
);

// Get signed upload URL for organization logo (admin only)
router.post(
    '/:organizationId/branding/logo-upload-url',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.getLogoUploadUrl),
);

// Delete organization logo (admin only)
router.delete(
    '/:organizationId/branding/logo',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.deleteLogo),
);

// List access links for organization
router.get(
    '/:organizationId/access-links',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(AccessLinkController.listOrganizationAccessLinks),
);

// Member access link management
router.post(
    '/:organizationId/access-links/member',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(AccessLinkController.createMemberAccessLink),
);

router.delete(
    '/:organizationId/access-links/:linkId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(AccessLinkController.archiveMemberAccessLink),
);

// Resend access link invitation
router.post(
    '/:organizationId/access-links/:linkId/resend',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(AccessLinkController.resendMemberAccessLink),
);

export default router;
