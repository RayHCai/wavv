import { Router } from 'express';

import { OrganizationController } from '@/controllers/organization.controller';
import { AccessLinkController } from '@/controllers/access-link.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requirePermission,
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
    requirePermission('ORG_VIEW', {
        resourceIdParam: 'id',
        resourceType: 'organization',
    }),
    asyncHandler(OrganizationController.getOrganization),
);

// Rename an organization
router.patch(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_EDIT', {
        resourceIdParam: 'id',
        resourceType: 'organization',
    }),
    asyncHandler(OrganizationController.renameOrganization),
);

// Delete an organization (marks all users as inactive)
router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_DELETE', {
        resourceIdParam: 'id',
        resourceType: 'organization',
    }),
    asyncHandler(OrganizationController.deleteOrganization),
);

// Get all members of an organization
router.get(
    '/:id/members',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'organization',
    }),
    asyncHandler(OrganizationController.getMembers),
);

// Remove a user from an organization (marks user as inactive)
router.delete(
    '/:id/users/:userId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'organization',
    }),
    asyncHandler(OrganizationController.removeUser),
);

// Update a member's role in the organization
router.patch(
    '/:id/users/:userId/role',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_MANAGE_MEMBERS', {
        resourceIdParam: 'id',
        resourceType: 'organization',
    }),
    asyncHandler(OrganizationController.updateMemberRole),
);

// Member access link management
router.post(
    '/:organizationId/access-links/member',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_MANAGE_MEMBERS', {
        resourceIdParam: 'organizationId',
        resourceType: 'organization',
    }),
    asyncHandler(AccessLinkController.createMemberAccessLink),
);

router.delete(
    '/:organizationId/access-links/:linkId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_MANAGE_MEMBERS', {
        resourceIdParam: 'organizationId',
        resourceType: 'organization',
    }),
    asyncHandler(AccessLinkController.archiveMemberAccessLink),
);

export default router;
