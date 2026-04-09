import { Router } from 'express';
import { ChatController } from '@/controllers/chat.controller';
import { authenticate, requireAuth, loadAuthContext } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// SSE stream for real-time chat responses (frontend subscribes)
router.get(
    '/:conversationId/messages/:messageId/stream',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(ChatController.streamMessageResponse),
);

// Worker pushes stream events (thinking, content deltas, citations, done)
router.post(
    '/:conversationId/messages/:messageId/stream-events',
    authenticate,
    requireAuth('service'),
    asyncHandler(ChatController.pushStreamEvent),
);

// Conversation CRUD operations
router.get(
    '/',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(ChatController.getUserConversations),
);

router.post(
    '/',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    asyncHandler(ChatController.createConversation),
);

router.get(
    '/:id',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    asyncHandler(ChatController.getConversationById),
);
router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(ChatController.deleteConversation),
);

// Add message to existing conversation (user or agent authentication)
router.post(
    '/:id/messages',
    authenticate,
    requireAuth('user', 'agent'),
    loadAuthContext,
    asyncHandler(ChatController.addMessageToConversation),
);

// Update message feedback (thumbs up/down)
router.patch(
    '/messages/:messageId/feedback',
    authenticate,
    requireAuth('user'),
    loadAuthContext,
    asyncHandler(ChatController.updateMessageFeedback),
);

// Get conversation history (service or agent authentication)
router.get(
    '/:id/history',
    authenticate,
    requireAuth('service', 'agent'),
    loadAuthContext,
    asyncHandler(ChatController.getConversationHistory),
);

// Response update operation (service authentication required)
router.patch(
    '/:id/response',
    authenticate,
    requireAuth('service'),
    asyncHandler(ChatController.updateMessageResponse),
);

export default router;
