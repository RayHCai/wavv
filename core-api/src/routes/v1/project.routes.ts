import { Router } from 'express';
import { ProjectController } from '@/controllers/project.controller';
import { CustomFieldController } from '@/controllers/customField.controller';
import { AccessLinkController } from '@/controllers/access-link.controller';
import { ApprovalController } from '@/controllers/approval.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireProjectAccess,
    requireProjectNotLocked,
    requireProjectNotArchived,
    requireWorkspaceAccess,
    requireOrgMember,
    resolveWorkspaceParam,
    resolveProjectParam,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Get archived projects (organization-scoped)
router.get(
    '/archived',
    authenticate,
    requireAuth('user'),
    asyncHandler(ProjectController.getArchivedProjects),
);

// Get projects by workspace
router.get(
    '/workspace/:workspaceId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveWorkspaceParam('workspaceId'),
    requireWorkspaceAccess('guest', 'workspaceId'),
    asyncHandler(ProjectController.getProjectsByWorkspace),
);

// Project CRUD operations
router.post(
    '/',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgMember(),
    asyncHandler(ProjectController.createProject),
);
router.get(
    '/:id',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('guest', 'id'),
    asyncHandler(ProjectController.getProject),
);
router.patch(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('member', 'id'),
    requireProjectNotArchived('id'),
    requireProjectNotLocked('id'),
    asyncHandler(ProjectController.updateProject),
);
router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.deleteProject),
);

// Action history
router.get(
    '/:id/actions',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('guest', 'id'),
    asyncHandler(ActionController.getProjectActions),
);

// Copy project
router.post(
    '/:id/copy',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('member', 'id'),
    asyncHandler(ProjectController.copyProject),
);

// Member management
router.get(
    '/:id/members',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('guest', 'id'),
    asyncHandler(ProjectController.getMembers),
);
router.post(
    '/:id/members',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.addMember),
);
router.patch(
    '/:id/members/:userId/role',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.updateMemberRole),
);
router.delete(
    '/:id/members/:userId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.removeMember),
);

// Custom field management
router.get(
    '/:projectId/custom-fields',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(CustomFieldController.getCustomFieldsByProject),
);

router.post(
    '/:projectId/custom-fields',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(CustomFieldController.createCustomField),
);

router.get(
    '/:projectId/custom-fields/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(CustomFieldController.getCustomField),
);

router.patch(
    '/:projectId/custom-fields/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(CustomFieldController.updateCustomField),
);

router.delete(
    '/:projectId/custom-fields/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(CustomFieldController.deleteCustomField),
);

// List access links for project
router.get(
    '/:projectId/access-links',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    asyncHandler(AccessLinkController.listProjectAccessLinks),
);

// Guest access link management
router.post(
    '/:projectId/access-links/guest',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    asyncHandler(AccessLinkController.createGuestAccessLink),
);

router.delete(
    '/:projectId/access-links/:linkId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    asyncHandler(AccessLinkController.archiveGuestAccessLink),
);

// Approval workflow configuration
router.get(
    '/:projectId/approval-workflow',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(ApprovalController.getWorkflow),
);

router.put(
    '/:projectId/approval-workflow',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('projectId'),
    requireProjectAccess('full', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(ApprovalController.setWorkflow),
);

// Archive project
router.patch(
    '/:id/archive',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.archiveProject),
);

// Reorder project
router.patch(
    '/:id/reorder',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('member', 'id'),
    asyncHandler(ProjectController.reorderProject),
);

// Lock project (Project Manager only)
router.patch(
    '/:id/lock',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.lockProject),
);

// Unlock project (Project Manager only)
router.patch(
    '/:id/unlock',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    resolveProjectParam('id'),
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.unlockProject),
);

export default router;
