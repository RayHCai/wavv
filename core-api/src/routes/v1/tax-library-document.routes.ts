import { Router } from 'express';

import { TaxLibraryDocumentController } from '@/controllers/tax-library-document.controller';
import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { requireUserAuth, loadAuthContext } from '@/middleware';

const router = Router();

router.get(
    '/organization/:organizationId',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(TaxLibraryDocumentController.getOrganizationDocuments),
);

router.delete(
    '/:id',
    requireUserAuth,
    loadAuthContext,
    asyncHandler(DocumentController.deleteDocument),
);

export default router;
