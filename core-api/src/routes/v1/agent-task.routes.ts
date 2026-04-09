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
