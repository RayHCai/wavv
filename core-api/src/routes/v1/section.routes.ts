import { Router } from 'express';
import { SectionController } from '@/controllers/section.controller';
import {
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess,
} from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

router.get(
    '/:projectId/sections',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('guest', 'projectId'),
    asyncHandler(SectionController.getSections),
);

router.post(
    '/:projectId/sections',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(SectionController.createSection),
);

router.patch(
    '/:projectId/sections/:sectionId',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(SectionController.updateSection),
);

router.delete(
    '/:projectId/sections/:sectionId',
    requireUserAuth,
    loadAuthContext,
    requireProjectAccess('member', 'projectId'),
    asyncHandler(SectionController.deleteSection),
);

export default router;
