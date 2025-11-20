import { Router } from 'express';

import { DocumentController } from '@/controllers/document.controller';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

router.post('/upload', asyncHandler(DocumentController.uploadDocument));

export default router;
