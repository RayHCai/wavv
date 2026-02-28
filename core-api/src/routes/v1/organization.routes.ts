import { Router } from 'express';

import { OrganizationController } from '@/controllers/organization.controller';
import { AccessLinkController } from '@/controllers/access-link.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// All organization routes require authentication

// Create a new organization
router.post(
    '/',
    requireUserAuth,
    asyncHandler(OrganizationController.createOrganization),
);

// Get an organization by ID
router.get(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(OrganizationController.getOrganization),
);

// Rename an organization
router.patch(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.renameOrganization),
);

// Update organization details (industry, size, description)
router.patch(
    '/:id/details',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.updateDetails),
);

// Delete an organization (marks all users as inactive)
router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.deleteOrganization),
);

// Get all members of an organization
router.get(
    '/:id/members',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.getMembers),
);

// Remove a user from an organization (marks user as inactive)
router.delete(
    '/:id/users/:userId',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.removeUser),
);

// Update a member's role in the organization
router.patch(
    '/:id/users/:userId/role',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(OrganizationController.updateMemberRole),
);

// Member access link management
router.post(
    '/:organizationId/access-links/member',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(AccessLinkController.createMemberAccessLink),
);

router.delete(
    '/:organizationId/access-links/:linkId',
    requireUserAuth,
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(AccessLinkController.archiveMemberAccessLink),
);

export default router;
