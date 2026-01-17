import { Router } from 'express';
import { ChatController } from '../../controllers/chat.controller';
import { requireUserAuth, requireServiceAuth } from '../../middleware/auth';
import { asyncHandler } from '../../utils/asyncHandler';

const router = Router();

// Chat CRUD operations
router.get('/', requireUserAuth, asyncHandler(ChatController.getUserChats));

router.post('/', requireUserAuth, asyncHandler(ChatController.createChat));

router.get('/:id', requireUserAuth, asyncHandler(ChatController.getChatById));
router.delete('/:id', requireUserAuth, asyncHandler(ChatController.deleteChat));

// Status update operation (service authentication required)
router.patch(
    '/:id/status',
    requireServiceAuth,
    asyncHandler(ChatController.updateChatStatus),
);

// Response update operation (service authentication required)
router.patch(
    '/:id/response',
    requireServiceAuth,
    asyncHandler(ChatController.updateChatResponse),
);

export default router;
