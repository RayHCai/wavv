import { Router } from 'express';
import { ChatController } from '@/controllers/chat.controller';
import { requireUserAuth, requireServiceAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// Conversation CRUD operations
router.get(
    '/',
    requireUserAuth,
    asyncHandler(ChatController.getUserConversations),
);

router.post(
    '/',
    requireUserAuth,
    asyncHandler(ChatController.createConversation),
);

router.get(
    '/:id',
    requireUserAuth,
    asyncHandler(ChatController.getConversationById),
);
router.delete(
    '/:id',
    requireUserAuth,
    asyncHandler(ChatController.deleteConversation),
);

// Add message to existing conversation (user authentication required)
router.post(
    '/:id/messages',
    requireUserAuth,
    asyncHandler(ChatController.addMessageToConversation),
);

// Get conversation history for worker service (service authentication required)
router.get(
    '/:id/history',
    requireServiceAuth,
    asyncHandler(ChatController.getConversationHistory),
);

// Response update operation (service authentication required)
router.patch(
    '/:id/response',
    requireServiceAuth,
    asyncHandler(ChatController.updateMessageResponse),
);

export default router;
