import { Router } from 'express';
import { ProjectController } from '../../controllers/project.controller';
import { CustomFieldController } from '../../controllers/customField.controller';
import { AccessLinkController } from '../../controllers/access-link.controller';
import { ApprovalController } from '../../controllers/approval.controller';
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

// Copy project
router.post(
    '/:id/copy',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.copyProject),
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

// Custom field management
router.get(
    '/:projectId/custom-fields',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CustomFieldController.getCustomFieldsByProject),
);

router.post(
    '/:projectId/custom-fields',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CustomFieldController.createCustomField),
);

router.get(
    '/:projectId/custom-fields/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CustomFieldController.getCustomField),
);

router.patch(
    '/:projectId/custom-fields/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CustomFieldController.updateCustomField),
);

router.delete(
    '/:projectId/custom-fields/:id',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(CustomFieldController.deleteCustomField),
);

// Guest access link management
router.post(
    '/:projectId/access-links/guest',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_MANAGE_MEMBERS', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(AccessLinkController.createGuestAccessLink),
);

router.delete(
    '/:projectId/access-links/:linkId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_MANAGE_MEMBERS', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(AccessLinkController.archiveGuestAccessLink),
);

// Approval workflow configuration
router.get(
    '/:projectId/approval-workflow',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_VIEW', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(ApprovalController.getWorkflow),
);

router.put(
    '/:projectId/approval-workflow',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'projectId',
        resourceType: 'project',
    }),
    asyncHandler(ApprovalController.setWorkflow),
);

// Reorder project
router.patch(
    '/:id/reorder',
    requireUserAuth,
    loadAuthContext,
    requirePermission('PROJECT_EDIT', {
        resourceIdParam: 'id',
        resourceType: 'project',
    }),
    asyncHandler(ProjectController.reorderProject),
);

export default router;
