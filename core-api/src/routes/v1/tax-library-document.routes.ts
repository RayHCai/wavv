import { Router } from 'express';

import { TaxLibraryDocumentController } from '@/controllers/tax-library-document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import {
    requireUserAuth,
    loadAuthContext,
    requirePermission,
} from '@/middleware';

const router = Router();

// Get all TaxLibraryDocuments for an organization (requires user auth and ORG_VIEW permission)
router.get(
    '/organization/:organizationId',
    requireUserAuth,
    loadAuthContext,
    requirePermission('ORG_VIEW', {
        resourceType: 'organization',
        resourceIdParam: 'organizationId',
    }),
    asyncHandler(
        TaxLibraryDocumentController.getOrganizationTaxLibraryDocuments,
    ),
);

export default router;
