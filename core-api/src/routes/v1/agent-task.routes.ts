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

router.post(
    '/',
    authenticate,
    requireAuth('user'),
    asyncHandler(AgentTaskController.createAgentTask),
);

router.get(
    '/:id',
    authenticate,
    requireAuth('user'),
    asyncHandler(AgentTaskController.getAgentTaskById),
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
