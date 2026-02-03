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

// Check if there's an active job for a document
// Requires service authentication
router.get(
    '/by-document/:documentId/has-active',
    requireServiceAuth,
    asyncHandler(ServiceJobController.checkActiveJobForDocument),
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
