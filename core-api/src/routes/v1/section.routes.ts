import { Router } from 'express';
import { SectionController } from '@/controllers/section.controller';
import {
    authenticate,
    requireAuth,
    loadAuthContext,
    requireProjectAccess,
    requireProjectNotLocked,
    requireProjectNotArchived,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

router.get(
    '/:projectId/sections',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(SectionController.getSections),
);

router.post(
    '/:projectId/sections',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(SectionController.createSection),
);

router.patch(
    '/:projectId/sections/:sectionId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(SectionController.updateSection),
);

router.delete(
    '/:projectId/sections/:sectionId',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    requireProjectNotArchived('projectId'),
    requireProjectNotLocked('projectId'),
    asyncHandler(SectionController.deleteSection),
);

export default router;
