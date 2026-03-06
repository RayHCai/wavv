import { Router } from 'express';

import { TaxLibraryDocumentController } from '@/controllers/tax-library-document.controller';
import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';
import { authenticate, requireAuth, loadAuthContext } from '@/middleware';

const router = Router();

router.get(
    '/organization/:organizationId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(TaxLibraryDocumentController.getOrganizationDocuments),
);

router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(DocumentController.deleteDocument),
);

export default router;
