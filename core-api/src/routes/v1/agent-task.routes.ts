import { Router } from 'express';
import { AgentTaskController } from '@/controllers/agent-task.controller';
import { authenticate, requireAuth } from '@/middleware';
import { asyncHandler } from '@/utils/asyncHandler';

const router = Router();

// User-authenticated endpoints
router.get(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(AgentTaskController.getAgentTasks),
);

// Create agent task (user auth derives identity from JWT, service auth requires body fields)
router.post(
    '/',
    authenticate,
    requireAuth('user', 'service'),
    asyncHandler(AgentTaskController.createAgentTask),
);

// SSE stream for agent task progress (user auth)
router.get(
    '/:id/stream',
    authenticate,
    requireAuth('user'),
    asyncHandler(AgentTaskController.streamTaskProgress),
);

// Persisted streaming event log for replay / continuation-task seeding
router.get(
    '/:id/events',
    authenticate,
    requireAuth('user'),
    asyncHandler(AgentTaskController.getEvents),
);

// Interrupt a running task (user auth)
router.post(
    '/:id/interrupt',
    authenticate,
    requireAuth('user'),
    asyncHandler(AgentTaskController.interruptTask),
);

// Conversation context for multi-turn chat (scoped token auth)
router.get(
    '/:id/conversation-context',
    authenticate,
    requireAuth('agent'),
    asyncHandler(AgentTaskController.getConversationContext),
);

// Get agent task by ID (user polls for UI, service/worker polls for result)
router.get(
    '/:id',
    authenticate,
    requireAuth('user', 'service'),
    asyncHandler(AgentTaskController.getAgentTaskById),
);

// Agent pushes stream events (scoped token auth)
router.post(
    '/:id/stream-events',
    authenticate,
    requireAuth('agent'),
    asyncHandler(AgentTaskController.pushStreamEvent),
);

// Human-In-the-Loop endpoints
//
// Agent registers a HIL prompt and pauses while it long-polls the await
// endpoint below. The user-facing UI receives the prompt via the SSE stream
// (event: hil_request) and POSTs the answer to the respond endpoint, which
// resolves the agent's await call.
router.post(
    '/:id/hil-requests',
    authenticate,
    requireAuth('agent'),
    asyncHandler(AgentTaskController.createHilRequest),
);

router.get(
    '/:id/hil-requests/:requestId/await',
    authenticate,
    requireAuth('agent'),
    asyncHandler(AgentTaskController.awaitHilResponse),
);

router.post(
    '/:id/hil-requests/:requestId/respond',
    authenticate,
    requireAuth('user', 'service'),
    asyncHandler(AgentTaskController.submitHilResponse),
);

// Agent-orchestrator callback endpoints (scoped token auth)
router.post(
    '/:id/response',
    authenticate,
    requireAuth('agent'),
    asyncHandler(AgentTaskController.submitResponse),
);

router.patch(
    '/:id/status',
    authenticate,
    requireAuth('agent'),
    asyncHandler(AgentTaskController.updateStatus),
);

export default router;
