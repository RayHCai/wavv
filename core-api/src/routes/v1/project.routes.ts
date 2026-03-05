import { Router } from 'express';
import { ProjectController } from '@/controllers/project.controller';
import { CustomFieldController } from '@/controllers/customField.controller';
import { AccessLinkController } from '@/controllers/access-link.controller';
import { ApprovalController } from '@/controllers/approval.controller';
import { ActionController } from '@/controllers/action.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess,
    requireWorkspaceAccess,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Get projects by workspace
router.get(
    '/workspace/:workspaceId',
    requireUserAuth,
    loadAuthContext,
    requireWorkspaceAccess('guest', 'workspaceId'),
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
    requireProjectAccess('guest', 'id'),
    asyncHandler(ProjectController.getProject),
);
router.patch(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'id'),
    asyncHandler(ProjectController.updateProject),
);
router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.deleteProject),
);

// Action history
router.get(
    '/:id/actions',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'id'),
    asyncHandler(ActionController.getProjectActions),
);

// Copy project
router.post(
    '/:id/copy',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'id'),
    asyncHandler(ProjectController.copyProject),
);

// Member management
router.post(
    '/:id/members',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.addMember),
);
router.delete(
    '/:id/members/:userId',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.removeMember),
);

// Custom field management
router.get(
    '/:projectId/custom-fields',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(CustomFieldController.getCustomFieldsByProject),
);

router.post(
    '/:projectId/custom-fields',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(CustomFieldController.createCustomField),
);

router.get(
    '/:projectId/custom-fields/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(CustomFieldController.getCustomField),
);

router.patch(
    '/:projectId/custom-fields/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(CustomFieldController.updateCustomField),
);

router.delete(
    '/:projectId/custom-fields/:id',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(CustomFieldController.deleteCustomField),
);

// Guest access link management
router.post(
    '/:projectId/access-links/guest',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'projectId'),
    asyncHandler(AccessLinkController.createGuestAccessLink),
);

router.delete(
    '/:projectId/access-links/:linkId',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'projectId'),
    asyncHandler(AccessLinkController.archiveGuestAccessLink),
);

// Approval workflow configuration
router.get(
    '/:projectId/approval-workflow',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(ApprovalController.getWorkflow),
);

router.put(
    '/:projectId/approval-workflow',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(ApprovalController.setWorkflow),
);

// Archive project
router.patch(
    '/:id/archive',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('full', 'id'),
    asyncHandler(ProjectController.archiveProject),
);

// Reorder project
router.patch(
    '/:id/reorder',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'id'),
    asyncHandler(ProjectController.reorderProject),
);

export default router;
