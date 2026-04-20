import { randomUUID } from 'crypto';
import { Response } from 'express';
import { AgentTaskEventType, AgentTaskStatus } from '@prisma/client';
import { ServiceAuthRequest } from '@/types';
import { AgentTaskService } from '@/services/agent-task.service';
import { AgentTaskEventService } from '@/services/agent-task-event.service';
import { AgentOrchestratorService } from '@/services/agent-orchestrator.service';
import { ChatService } from '@/services/chat.service';
import { UserService } from '@/services/user.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { sseManager } from '@/lib/sse-manager';
import { hilManager } from '@/lib/hil-manager';

const TERMINAL_STATUSES: ReadonlySet<AgentTaskStatus> = new Set([
    AgentTaskStatus.COMPLETED,
    AgentTaskStatus.FAILED,
    AgentTaskStatus.INTERRUPTED,
]);

/**
 * SSE event names the agent runtime is allowed to push.
 *
 *  - thinking      → model started reasoning (cache-warm phase)
 *  - reasoning     → free-form internal reasoning text (extended-thinking deltas)
 *  - content_delta → incremental visible-text deltas
 *  - tool_use      → model committed to a tool call
 *  - tool_result   → tool finished; payload includes a preview of the result
 *  - hil_request   → mirrored HIL prompt (written by hilManager, not by the agent)
 *  - hil_response  → mirrored HIL reply (written by hilManager)
 *  - done          → terminal success event with the final output
 *  - error         → terminal failure event
 *  - interrupted   → terminal event written when the user interrupts a run
 *                    (server-originated; agent runtime does not push this)
 */
const VALID_STREAM_EVENTS: readonly string[] = [
    'thinking',
    'reasoning',
    'tool_use',
    'tool_result',
    'content_delta',
    'hil_request',
    'hil_response',
    'done',
    'error',
    'interrupted',
];

// Bound how long a single long-poll await call can hold a connection open.
const HIL_AWAIT_MAX_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const HIL_AWAIT_DEFAULT_TIMEOUT_MS = 25 * 1000; // 25s — under most LB timeouts

export class AgentTaskController {
    /**
     * Dispatch an agent task to the orchestrator service.
     * Shared by both user-auth and service-auth creation flows.
     */
    private static async dispatchToOrchestrator(
        agentTask: { id: string; scopedToken: string },
        prompt: string,
        context: Record<string, any>,
        res: Response,
    ): Promise<Response | null> {
        try {
            await AgentOrchestratorService.createTask({
                agentTaskId: agentTask.id,
                authToken: agentTask.scopedToken,
                task: prompt,
                context,
            });
            return null; // success
        }
        catch (orchestratorError) {
            logger.error('Failed to send task to agent orchestrator', {
                error:
                    orchestratorError instanceof Error
                        ? orchestratorError.message
                        : orchestratorError,
                agentTaskId: agentTask.id,
            });

            await AgentTaskService.updateAgentTaskStatus(
                agentTask.id,
                'FAILED',
            );

            return ResponseUtil.error(
                res,
                'Failed to send task to agent orchestrator',
                502,
                'ORCHESTRATOR_ERROR',
            );
        }
    }

    /**
     * Create a new agent task
     * POST /api/v1/agent-tasks
     * Auth: requireAuth('user', 'service')
     *
     * User auth: derives createdById/organizationId from Clerk JWT.
     * Service auth: requires createdById/organizationId in request body.
     */
    static async createAgentTask(req: ServiceAuthRequest, res: Response) {
        const { prompt, context, previousTaskId } = req.body;

        if (!prompt || typeof prompt !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: prompt',
                400,
                'VALIDATION_ERROR',
            );
        }

        let createdById: string;
        let organizationId: string;

        if (req.isServiceAuth) {
            // Service auth: caller must provide identity fields
            const { createdById: bodyCreatedById, organizationId: bodyOrgId } =
                req.body;

            if (!bodyCreatedById || typeof bodyCreatedById !== 'string') {
                return ResponseUtil.error(
                    res,
                    'Missing required field: createdById',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            if (!bodyOrgId || typeof bodyOrgId !== 'string') {
                return ResponseUtil.error(
                    res,
                    'Missing required field: organizationId',
                    400,
                    'VALIDATION_ERROR',
                );
            }

            createdById = bodyCreatedById;
            organizationId = bodyOrgId;
        }
        else {
            // User auth: derive from Clerk JWT
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            createdById = user.id;
            organizationId = user.organizationId;
        }

        if (previousTaskId !== undefined && previousTaskId !== null) {
            if (typeof previousTaskId !== 'string') {
                return ResponseUtil.error(
                    res,
                    'previousTaskId must be a string when provided',
                    400,
                    'VALIDATION_ERROR',
                );
            }
            // Verify the linked parent exists and belongs to the same org
            // so callers can't smuggle in cross-tenant references.
            const parent =
                await AgentTaskService.getAgentTaskById(previousTaskId);
            if (!parent || parent.organizationId !== organizationId) {
                return ResponseUtil.error(
                    res,
                    'previousTaskId does not reference a task in your organization',
                    400,
                    'VALIDATION_ERROR',
                );
            }
        }

        const agentTask = await AgentTaskService.createAgentTask({
            prompt,
            context: context ?? {},
            createdById,
            organizationId,
            previousTaskId: previousTaskId ?? null,
        });

        const errorResponse = await AgentTaskController.dispatchToOrchestrator(
            agentTask,
            prompt,
            context ?? {},
            res,
        );
        if (errorResponse) return errorResponse;

        return ResponseUtil.success(res, agentTask, 201);
    }

    /**
     * Get all agent tasks for the authenticated user's organization
     * GET /api/v1/agent-tasks
     * Auth: requireUserAuth
     */
    static async getAgentTasks(req: ServiceAuthRequest, res: Response) {
        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        const agentTasks = await AgentTaskService.getAgentTasksByOrganization(
            user.organizationId,
        );

        return ResponseUtil.success(res, agentTasks);
    }

    /**
     * Get an agent task by ID
     * GET /api/v1/agent-tasks/:id
     * Auth: requireAuth('user', 'service')
     *
     * Service auth: full access (worker polling for result).
     * User auth: restricted to same organization.
     */
    static async getAgentTaskById(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        const agentTask = await AgentTaskService.getAgentTaskById(id);
        if (!agentTask) {
            return ResponseUtil.error(
                res,
                'Agent task not found',
                404,
                'NOT_FOUND',
            );
        }

        // User auth: verify same organization
        if (!req.isServiceAuth) {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (agentTask.organizationId !== user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to view this agent task',
                    403,
                    'FORBIDDEN',
                );
            }
        }

        return ResponseUtil.success(res, agentTask);
    }

    /**
     * Callback: agent-orchestrator submits a response
     * GET /api/v1/agent-tasks/:id/conversation-context
     * Auth: requireAuth('agent')
     *
     * Returns prior completed turns (prompt + response) for the task's
     * conversation.  The agent runtime calls this once at the start of a
     * run to build multi-turn LLM context.
     */
    static async getConversationContext(
        req: ServiceAuthRequest,
        res: Response,
    ) {
        const { id } = req.params;

        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only access its own task',
                403,
                'FORBIDDEN',
            );
        }

        const turns = await AgentTaskService.getConversationContext(id);
        return ResponseUtil.success(res, { turns });
    }

    /**
     * POST /api/v1/agent-tasks/:id/response
     * Auth: requireAgentTokenAuth
     *
     * Body: { output: string, reasoning_steps?: object, citations?: Citation[] }
     *
     * If the agent task belongs to a chat conversation and citations are
     * provided, we persist them as Citation rows tied to the task +
     * conversation. Non-chat agent tasks (MCP, internal scripts) silently
     * skip citation persistence — citations only make sense in a
     * conversation context.
     */
    static async submitResponse(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { reasoning_steps, output, citations } = req.body;

        // Verify the agent can only operate on its own task
        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only submit responses for its own task',
                403,
                'FORBIDDEN',
            );
        }

        if (!output || typeof output !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: output',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (citations !== undefined && !Array.isArray(citations)) {
            return ResponseUtil.error(
                res,
                'citations must be an array when provided',
                400,
                'VALIDATION_ERROR',
            );
        }

        const agentTask = await AgentTaskService.getAgentTaskById(id);
        if (!agentTask) {
            return ResponseUtil.error(
                res,
                'Agent task not found',
                404,
                'NOT_FOUND',
            );
        }

        if (agentTask.response) {
            return ResponseUtil.error(
                res,
                'Agent task already has a response',
                409,
                'CONFLICT',
            );
        }

        if (TERMINAL_STATUSES.has(agentTask.status)) {
            return ResponseUtil.error(
                res,
                `Task is already ${agentTask.status.toLowerCase()}`,
                409,
                'TASK_TERMINAL',
            );
        }

        const result = await AgentTaskService.createAgentTaskResponse({
            agentTaskId: id,
            reasoningSteps: reasoning_steps,
            output,
        });

        // Persist citations as their own rows. No-op for non-chat tasks
        // (ChatService checks the task's conversationId internally).
        if (citations && citations.length > 0) {
            await ChatService.persistCitations(id, citations);
        }

        // Drop any HIL requests that were still pending — the task is done.
        hilManager.cancelForTask(id);

        // Persist the terminal `done` event so reconnecting clients see
        // the stream close cleanly even if the live `done` broadcast was
        // already sent by the agent runtime (dedupe on eventId).
        await AgentTaskEventService.append({
            agentTaskId: id,
            eventId: randomUUID(),
            type: AgentTaskEventType.DONE,
            data: {
                agentTaskId: id,
                output,
            },
        });

        return ResponseUtil.success(res, result.agentTask);
    }

    /**
     * Callback: update agent task status
     * PATCH /api/v1/agent-tasks/:id/status
     * Auth: requireAgentTokenAuth
     */
    static async updateStatus(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { status } = req.body;

        // Verify the agent can only operate on its own task
        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only update status for its own task',
                403,
                'FORBIDDEN',
            );
        }

        // COMPLETED is only reachable via POST /:id/response (atomic with response creation).
        // PENDING is the initial state and should only move forward.
        const validStatuses = ['IN_PROGRESS', 'FAILED'];

        if (!status || !validStatuses.includes(status)) {
            return ResponseUtil.error(
                res,
                `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
                400,
                'VALIDATION_ERROR',
            );
        }

        const agentTask = await AgentTaskService.updateAgentTaskStatus(
            id,
            status,
        );

        // If the task moved to a terminal state, drop any pending HIL
        // requests and persist an `error` event so reconnecting clients
        // see the stream close.
        if (status === 'FAILED') {
            hilManager.cancelForTask(id);
            await AgentTaskEventService.append({
                agentTaskId: id,
                eventId: randomUUID(),
                type: AgentTaskEventType.ERROR,
                data: { agentTaskId: id, reason: 'Task failed' },
            });
        }

        return ResponseUtil.success(res, agentTask);
    }

    /**
     * SSE stream for agent task progress
     * GET /api/v1/agent-tasks/:id/stream
     *
     * Supports resume via the `Last-Event-ID` header (native EventSource)
     * or a `?sinceSeq=N` query param (our fetch-based client). On
     * reconnect we replay every persisted event with `sequence > sinceSeq`
     * before subscribing to live events, so no streamed content is lost
     * across drops or page refreshes. If the task is already in a
     * terminal state, we replay everything and close the stream.
     */
    static async streamTaskProgress(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<Response | void> {
        const { id } = req.params;

        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        try {
            const agentTask = await AgentTaskService.getAgentTaskById(id);
            if (!agentTask) {
                return ResponseUtil.error(
                    res,
                    'Agent task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            // Verify same organization
            if (agentTask.organizationId !== user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to stream this agent task',
                    403,
                    'FORBIDDEN',
                );
            }

            // Resolve the resume cursor. `Last-Event-ID` is sent by native
            // EventSource on reconnect; `?sinceSeq=N` is the explicit form
            // used by our fetch-based client.
            const lastEventIdHeader = req.header('Last-Event-ID');
            const sinceSeqQuery = req.query.sinceSeq;
            const sinceSeq = AgentTaskController.parseSinceSeq(
                lastEventIdHeader,
                sinceSeqQuery,
            );

            // Set SSE headers
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();

            // Send connected event (carries no id so clients don't treat
            // it as a replayable cursor).
            res.write(
                `event: connected\ndata: ${JSON.stringify({ agentTaskId: id, sinceSeq })}\n\n`,
            );

            // Replay persisted events strictly after `sinceSeq`.
            const missed = await AgentTaskEventService.listSince(id, sinceSeq);
            for (const ev of missed) {
                const payload = AgentTaskController.serializeEventPayload(ev);
                res.write(
                    `id: ${ev.sequence}\nevent: ${AgentTaskEventService.sseEventName(ev.type)}\ndata: ${JSON.stringify(payload)}\n\n`,
                );
            }

            // If terminal, the replay above already contains done/error/
            // interrupted. Close the stream.
            if (TERMINAL_STATUSES.has(agentTask.status)) {
                return res.end();
            }

            // Subscribe to live events. A new append between our DB read
            // and subscribe could land twice (once via replay, once via
            // broadcast) — the frontend dedupes on eventId so this is
            // safe.
            const client = {
                res,
                userId: user.id,
                connectedAt: new Date(),
            };
            sseManager.addClient(id, client);

            // Cleanup on disconnect
            req.on('close', () => {
                sseManager.removeClient(id, client);
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to establish SSE stream for agent task', {
                error: errorMessage,
                agentTaskId: id,
            });

            if (!res.headersSent) {
                return ResponseUtil.error(
                    res,
                    `Failed to establish stream: ${errorMessage}`,
                    500,
                    'INTERNAL_SERVER_ERROR',
                );
            }
        }
    }

    /**
     * Resolve the SSE resume cursor from either `Last-Event-ID` or a
     * `?sinceSeq=N` query param. Invalid values fall back to 0 (replay
     * from the beginning).
     */
    private static parseSinceSeq(
        lastEventId: string | undefined,
        sinceSeqQuery: unknown,
    ): number {
        const raw =
            typeof sinceSeqQuery === 'string' && sinceSeqQuery.length > 0
                ? sinceSeqQuery
                : lastEventId;
        if (!raw) return 0;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
    }

    /**
     * Build the SSE payload for a persisted event. Matches the shape
     * produced live by AgentTaskEventService.append so replay and live
     * streaming are interchangeable.
     */
    private static serializeEventPayload(ev: {
        eventId: string;
        sequence: number;
        data: unknown;
    }): Record<string, unknown> {
        const base = { eventId: ev.eventId, sequence: ev.sequence };
        if (ev.data && typeof ev.data === 'object') {
            return { ...base, ...(ev.data as Record<string, unknown>) };
        }
        return { ...base, value: ev.data };
    }

    /**
     * Agent pushes stream events for a task
     * POST /api/v1/agent-tasks/:id/stream-events
     *
     * Body: { event, eventId?, data }
     *
     * Each event is persisted to `agent_task_events` (append-only, with a
     * per-task monotonic `sequence`) and broadcast to connected SSE
     * clients. `eventId` is a client-generated UUID — reposts with the
     * same id are a no-op, so the agent can safely retry. If the task is
     * already in a terminal state (COMPLETED / FAILED / INTERRUPTED) we
     * reject with 409 so the agent can stop.
     *
     * The agent runtime is not allowed to push `hil_request`,
     * `hil_response`, or `interrupted` — those are server-originated.
     */
    static async pushStreamEvent(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { event, data, eventId } = req.body;

        // Verify the agent can only push events for its own task
        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only push events for its own task',
                403,
                'FORBIDDEN',
            );
        }

        if (!event || !VALID_STREAM_EVENTS.includes(event)) {
            return ResponseUtil.error(
                res,
                `Invalid event. Must be one of: ${VALID_STREAM_EVENTS.join(', ')}`,
                400,
                'VALIDATION_ERROR',
            );
        }

        // HIL + interrupted events are written by the server, not the agent.
        if (
            event === 'hil_request' ||
            event === 'hil_response' ||
            event === 'interrupted'
        ) {
            return ResponseUtil.error(
                res,
                `Event '${event}' is server-originated and cannot be pushed by the agent`,
                400,
                'VALIDATION_ERROR',
            );
        }

        const type = AgentTaskEventService.typeFromEventName(event);
        if (!type) {
            return ResponseUtil.error(
                res,
                `Unknown event type: ${event}`,
                400,
                'VALIDATION_ERROR',
            );
        }

        if (TERMINAL_STATUSES.has(req.agentTask.status)) {
            return ResponseUtil.error(
                res,
                `Task is already ${req.agentTask.status.toLowerCase()}`,
                409,
                'TASK_TERMINAL',
            );
        }

        const resolvedEventId =
            typeof eventId === 'string' && eventId.length > 0
                ? eventId
                : randomUUID();

        try {
            const persisted = await AgentTaskEventService.append({
                agentTaskId: id,
                eventId: resolvedEventId,
                type,
                data: data ?? {},
            });

            return ResponseUtil.success(res, {
                eventId: persisted.eventId,
                sequence: persisted.sequence,
                delivered: sseManager.getClientCount(id),
            });
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Failed to push agent task stream event', {
                error: errorMessage,
                agentTaskId: id,
                event,
            });
            return ResponseUtil.error(
                res,
                `Failed to push stream event: ${errorMessage}`,
                500,
                'INTERNAL_SERVER_ERROR',
            );
        }
    }

    /**
     * Agent registers a Human-In-the-Loop request and pauses.
     * POST /api/v1/agent-tasks/:id/hil-requests
     * Auth: requireAuth('agent')
     *
     * Body: { question: string, options?: string[], metadata?: object }
     * Returns: { requestId, agentTaskId, question, createdAt, ... }
     */
    static async createHilRequest(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { question, options, metadata } = req.body;

        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only create HIL requests for its own task',
                403,
                'FORBIDDEN',
            );
        }

        if (!question || typeof question !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: question',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (
            options !== undefined &&
            (!Array.isArray(options) ||
                options.some((o) => typeof o !== 'string'))
        ) {
            return ResponseUtil.error(
                res,
                'options must be an array of strings when provided',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (
            metadata !== undefined &&
            (typeof metadata !== 'object' || metadata === null)
        ) {
            return ResponseUtil.error(
                res,
                'metadata must be an object when provided',
                400,
                'VALIDATION_ERROR',
            );
        }

        const hilReq = await hilManager.create(id, question, options, metadata);

        return ResponseUtil.success(
            res,
            {
                requestId: hilReq.requestId,
                agentTaskId: hilReq.agentTaskId,
                question: hilReq.question,
                options: hilReq.options,
                metadata: hilReq.metadata,
                createdAt: hilReq.createdAt.toISOString(),
            },
            201,
        );
    }

    /**
     * Agent long-polls for the user's response to a HIL request.
     * GET /api/v1/agent-tasks/:id/hil-requests/:requestId/await
     * Auth: requireAuth('agent')
     *
     * Query: timeoutMs (optional, default 25s, max 5m)
     * Returns 200 with { status: 'resolved', response, ... } when answered,
     * or 204 with { status: 'pending' } if timeout elapses (the agent should
     * call again to keep waiting).
     */
    static async awaitHilResponse(req: ServiceAuthRequest, res: Response) {
        const { id, requestId } = req.params;

        if (!req.agentTask || req.agentTask.id !== id) {
            return ResponseUtil.error(
                res,
                'Agent can only await HIL responses for its own task',
                403,
                'FORBIDDEN',
            );
        }

        const existing = hilManager.get(requestId);
        if (!existing) {
            return ResponseUtil.error(
                res,
                'HIL request not found',
                404,
                'NOT_FOUND',
            );
        }
        if (existing.agentTaskId !== id) {
            return ResponseUtil.error(
                res,
                'HIL request does not belong to this agent task',
                403,
                'FORBIDDEN',
            );
        }

        const requestedTimeout = Number(req.query.timeoutMs);
        const timeoutMs =
            Number.isFinite(requestedTimeout) && requestedTimeout > 0
                ? Math.min(requestedTimeout, HIL_AWAIT_MAX_TIMEOUT_MS)
                : HIL_AWAIT_DEFAULT_TIMEOUT_MS;

        const resolved = await hilManager.wait(requestId, timeoutMs);

        if (!resolved) {
            return ResponseUtil.success(res, {
                status: 'pending',
                requestId,
            });
        }

        return ResponseUtil.success(res, {
            status: 'resolved',
            requestId: resolved.requestId,
            response: resolved.response,
            respondedBy: resolved.respondedBy,
            respondedAt: resolved.respondedAt.toISOString(),
        });
    }

    /**
     * User submits a reply to a HIL request.
     * POST /api/v1/agent-tasks/:id/hil-requests/:requestId/respond
     * Auth: requireAuth('user', 'service')
     *
     * Body: { response: string }
     */
    static async submitHilResponse(req: ServiceAuthRequest, res: Response) {
        const { id, requestId } = req.params;
        const { response } = req.body;

        if (!response || typeof response !== 'string') {
            return ResponseUtil.error(
                res,
                'Missing required field: response',
                400,
                'VALIDATION_ERROR',
            );
        }

        const hilReq = hilManager.get(requestId);
        if (!hilReq) {
            return ResponseUtil.error(
                res,
                'HIL request not found',
                404,
                'NOT_FOUND',
            );
        }
        if (hilReq.agentTaskId !== id) {
            return ResponseUtil.error(
                res,
                'HIL request does not belong to this agent task',
                403,
                'FORBIDDEN',
            );
        }

        // Verify the user can respond — service auth bypasses, otherwise the
        // user must be in the same organization as the agent task.
        let respondedBy = 'service';
        if (!req.isServiceAuth) {
            const user = await UserService.findUserByClerkId(req.clerkUserId!);
            if (!user) {
                return ResponseUtil.error(
                    res,
                    'User not found',
                    404,
                    'NOT_FOUND',
                );
            }

            const agentTask = await AgentTaskService.getAgentTaskById(id);
            if (!agentTask) {
                return ResponseUtil.error(
                    res,
                    'Agent task not found',
                    404,
                    'NOT_FOUND',
                );
            }

            if (agentTask.organizationId !== user.organizationId) {
                return ResponseUtil.error(
                    res,
                    'You do not have permission to respond to this HIL request',
                    403,
                    'FORBIDDEN',
                );
            }
            respondedBy = user.id;
        }

        const resolved = await hilManager.submit(
            requestId,
            response,
            respondedBy,
        );
        if (!resolved) {
            return ResponseUtil.error(
                res,
                'HIL request no longer pending',
                409,
                'CONFLICT',
            );
        }

        return ResponseUtil.success(res, {
            requestId: resolved.requestId,
            response: resolved.response,
            respondedBy: resolved.respondedBy,
            respondedAt: resolved.respondedAt.toISOString(),
        });
    }

    /**
     * Interrupt a running agent task.
     * POST /api/v1/agent-tasks/:id/interrupt
     * Auth: requireUserAuth
     *
     * Moves the task to INTERRUPTED, cancels any pending HIL waits,
     * writes an `INTERRUPTED` event so connected clients see the stream
     * terminate, and rejects the agent's scoped token on its next
     * callback (auth middleware filters non-active statuses). The agent
     * runtime will stop cooperatively in a follow-up change; until then
     * its in-flight callbacks are rejected with 401 (auth) or 409
     * (terminal state).
     */
    static async interruptTask(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;
        const { reason } = req.body ?? {};

        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        const agentTask = await AgentTaskService.getAgentTaskById(id);
        if (!agentTask) {
            return ResponseUtil.error(
                res,
                'Agent task not found',
                404,
                'NOT_FOUND',
            );
        }
        if (agentTask.organizationId !== user.organizationId) {
            return ResponseUtil.error(
                res,
                'You do not have permission to interrupt this agent task',
                403,
                'FORBIDDEN',
            );
        }
        if (TERMINAL_STATUSES.has(agentTask.status)) {
            return ResponseUtil.error(
                res,
                `Task is already ${agentTask.status.toLowerCase()}`,
                409,
                'TASK_TERMINAL',
            );
        }

        const updated = await AgentTaskService.updateAgentTaskStatus(
            id,
            AgentTaskStatus.INTERRUPTED,
        );

        hilManager.cancelForTask(id);

        await AgentTaskEventService.append({
            agentTaskId: id,
            eventId: randomUUID(),
            type: AgentTaskEventType.INTERRUPTED,
            data: {
                agentTaskId: id,
                reason: typeof reason === 'string' ? reason : null,
                interruptedBy: user.id,
            },
        });

        logger.info('Agent task interrupted', {
            agentTaskId: id,
            interruptedBy: user.id,
        });

        return ResponseUtil.success(res, updated);
    }

    /**
     * List persisted streaming events for an agent task.
     * GET /api/v1/agent-tasks/:id/events
     * Auth: requireUserAuth (same org)
     *
     * Used by the frontend to render a transcript of a prior
     * (interrupted or completed) run, and to seed a continuation task's
     * prompt/context.
     */
    static async getEvents(req: ServiceAuthRequest, res: Response) {
        const { id } = req.params;

        const user = await UserService.findUserByClerkId(req.clerkUserId!);
        if (!user) {
            return ResponseUtil.error(res, 'User not found', 404, 'NOT_FOUND');
        }

        const agentTask = await AgentTaskService.getAgentTaskById(id);
        if (!agentTask) {
            return ResponseUtil.error(
                res,
                'Agent task not found',
                404,
                'NOT_FOUND',
            );
        }
        if (agentTask.organizationId !== user.organizationId) {
            return ResponseUtil.error(
                res,
                'You do not have permission to read events for this agent task',
                403,
                'FORBIDDEN',
            );
        }

        const events = await AgentTaskEventService.listAll(id);
        return ResponseUtil.success(res, { events });
    }
}
