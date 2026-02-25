import { Router } from 'express';

import { ServiceJobController } from '@/controllers/service-job.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requirePermission,
    requireServiceAuth,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Create a new service job (parent or child)
// Requires service authentication
router.post(
    '/',
    requireServiceAuth,
    asyncHandler(ServiceJobController.createServiceJob),
);

// Get all jobs for an organization (nested with parents first and then a sub-list of children)
// Requires ORG_EDIT permission
router.get(
    '/organizations/:organizationId/jobs',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_EDIT', {
        resourceIdParam: 'organizationId',
        resourceType: 'organization',
    }),
    asyncHandler(ServiceJobController.getJobsByOrganization),
);

// Get parent job by SharePoint site ID
// Requires service authentication
router.get(
    '/parent/sharepoint/:sharepointSiteId',
    requireServiceAuth,
    asyncHandler(ServiceJobController.getParentJobBySharePointSite),
);

// Get parent job by document ID
// Requires service authentication
router.get(
    '/parent/document/:documentId',
    requireServiceAuth,
    asyncHandler(ServiceJobController.getParentJobByDocument),
);

// Get all jobs for a document
// Requires user authentication
router.get(
    '/by-document/:documentId',
    requireUserAuth,
    asyncHandler(ServiceJobController.getJobsByDocument),
);

// Check if there's an active job for a document in a specific phase
// Requires service authentication
router.get(
    '/by-document/:documentId/has-active-phase/:phase',
    requireServiceAuth,
    asyncHandler(ServiceJobController.checkActiveJobForDocumentPhase),
);

// Get active parent jobs for an organization
// Requires service authentication
router.get(
    '/organizations/:organizationId/active',
    requireServiceAuth,
    asyncHandler(ServiceJobController.getActiveJobs),
);

// Heartbeat: touch a job's updatedAt to signal progress
// Requires service authentication
router.patch(
    '/:id/heartbeat',
    requireServiceAuth,
    asyncHandler(ServiceJobController.heartbeatJob),
);

// Update job status
// Requires service authentication
router.patch(
    '/:id/status',
    requireServiceAuth,
    asyncHandler(ServiceJobController.updateJobStatus),
);

// Bulk update job statuses
// Requires service authentication
router.patch(
    '/bulk-status',
    requireServiceAuth,
    asyncHandler(ServiceJobController.bulkUpdateJobStatuses),
);

// Get a service job by ID
router.get(
    '/:id',
    requireUserAuth,
    asyncHandler(ServiceJobController.getServiceJobById),
);

export default router;
