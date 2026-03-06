import { Router } from 'express';

import { ServiceJobController } from '@/controllers/service-job.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireOrgAdmin,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Create a new service job (parent or child)
// Requires service authentication
router.post(
    '/',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.createServiceJob),
);

// Get all jobs for an organization (nested with parents first and then a sub-list of children)
// Requires org admin
router.get(
    '/organizations/:organizationId/jobs',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireOrgAdmin(),
    asyncHandler(ServiceJobController.getJobsByOrganization),
);

// Get parent job by SharePoint site ID
// Requires service authentication
router.get(
    '/parent/sharepoint/:sharepointSiteId',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.getParentJobBySharePointSite),
);

// Get parent job by document ID
// Requires service authentication
router.get(
    '/parent/document/:documentId',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.getParentJobByDocument),
);

// Get all jobs for a document
// Accepts both user and service authentication
router.get(
    '/by-document/:documentId',
    authenticate,
    asyncHandler(ServiceJobController.getJobsByDocument),
);

// Check if there's an active job for a document in a specific phase
// Requires service authentication
router.get(
    '/by-document/:documentId/has-active-phase/:phase',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.checkActiveJobForDocumentPhase),
);

// Get active parent jobs for an organization
// Requires service authentication
router.get(
    '/organizations/:organizationId/active',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.getActiveJobs),
);

// Heartbeat: touch a job's updatedAt to signal progress
// Requires service authentication
router.patch(
    '/:id/heartbeat',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.heartbeatJob),
);

// Update job status
// Requires service authentication
router.patch(
    '/:id/status',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.updateJobStatus),
);

// Bulk update job statuses
// Requires service authentication
router.patch(
    '/bulk-status',
    authenticate,
    requireAuth('service'),
    asyncHandler(ServiceJobController.bulkUpdateJobStatuses),
);

// Get a service job by ID
router.get(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(ServiceJobController.getServiceJobById),
);

export default router;
