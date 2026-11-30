import { Router } from 'express';
import { ChatController } from '@/controllers/chat.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

/**
 * Chat conversation routes — all user-auth only.
 *
 * The chat surface is a thin persistence layer on top of AgentTask:
 * each user message creates an AgentTask under the hood, the agent's
 * eventual response (and citations) are mirrored onto the linked
 * ChatMessage via the existing /agent-tasks/:id/response callback.
 *
 * Streaming is handled by the agent-task SSE endpoint — there is no
 * chat-specific SSE.
 */

router.get(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(ChatController.listConversations),
);

router.post(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(ChatController.createConversation),
);

router.get(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(ChatController.getConversation),
);

router.delete(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(ChatController.deleteConversation),
);

router.post(
    '/:id/messages',
    authenticate,
    requireAuth('user'),
    asyncHandler(ChatController.addMessageToConversation),
);

export default router;
