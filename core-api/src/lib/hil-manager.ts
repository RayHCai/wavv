import { randomUUID } from 'crypto';
import { AgentTaskEventType } from '@prisma/client';
import { AgentTaskEventService } from '@/services/agent-task-event.service';
import { logger } from '@/utils/logger';

export interface HilResponse {
    requestId: string;
    response: string;
    respondedBy: string;
    respondedAt: Date;
}

interface PendingHilRequest {
    requestId: string;
    agentTaskId: string;
    question: string;
    options?: string[];
    metadata?: Record<string, unknown>;
    createdAt: Date;
    response?: { value: string; respondedBy: string; respondedAt: Date };
    waiters: Array<(resp: HilResponse) => void>;
    cleanupTimer?: NodeJS.Timeout;
}

/**
 * In-memory Human-In-the-Loop (HIL) request manager.
 *
 * Lifecycle:
 *  1. Agent runtime POSTs `/agent-tasks/:id/hil-requests` to register a question.
 *     The manager stores it, broadcasts an `hil_request` SSE event to the
 *     subscribed user, and returns a requestId to the agent.
 *  2. The agent then long-polls `/agent-tasks/:id/hil-requests/:requestId/await`.
 *     The HTTP handler calls `wait()` which returns a Promise that resolves
 *     when the user replies, or null on timeout.
 *  3. The user replies via `/agent-tasks/:id/hil-requests/:requestId/respond`.
 *     `submit()` resolves all pending awaiters and broadcasts `hil_response`.
 *
 * Single-instance only. For multi-instance deployments, replace with Redis
 * pub/sub + a shared key/value store.
 */
class HilConnectionManager {
    private requests = new Map<string, PendingHilRequest>();

    // Auto-cleanup completed requests after 5 minutes so the user can still
    // fetch the final state shortly after responding without leaking memory.
    private static readonly CLEANUP_DELAY_MS = 5 * 60 * 1000;

    async create(
        agentTaskId: string,
        question: string,
        options?: string[],
        metadata?: Record<string, unknown>,
    ): Promise<PendingHilRequest> {
        const requestId = randomUUID();
        const req: PendingHilRequest = {
            requestId,
            agentTaskId,
            question,
            options,
            metadata,
            createdAt: new Date(),
            waiters: [],
        };
        this.requests.set(requestId, req);

        // Persist the HIL_REQUEST event. `append` also broadcasts over
        // SSE, so a reconnecting client can reconstruct the pending
        // prompt from the event log.
        await AgentTaskEventService.append({
            agentTaskId,
            eventId: randomUUID(),
            type: AgentTaskEventType.HIL_REQUEST,
            data: {
                requestId,
                agentTaskId,
                question,
                options,
                metadata,
                createdAt: req.createdAt.toISOString(),
            },
        });

        logger.info('HIL request created', {
            requestId,
            agentTaskId,
            hasOptions: !!options?.length,
        });

        return req;
    }

    get(requestId: string): PendingHilRequest | undefined {
        return this.requests.get(requestId);
    }

    /**
     * Wait for a user response. Resolves with the response when the user
     * replies, or null if the timeout elapses first. If the request already
     * has a response when called, returns immediately.
     */
    async wait(
        requestId: string,
        timeoutMs: number,
    ): Promise<HilResponse | null> {
        const req = this.requests.get(requestId);
        if (!req) return null;

        if (req.response) {
            return {
                requestId,
                response: req.response.value,
                respondedBy: req.response.respondedBy,
                respondedAt: req.response.respondedAt,
            };
        }

        return new Promise((resolve) => {
            const resolver = (resp: HilResponse) => {
                clearTimeout(timer);
                resolve(resp);
            };
            const timer = setTimeout(() => {
                req.waiters = req.waiters.filter((w) => w !== resolver);
                resolve(null);
            }, timeoutMs);
            req.waiters.push(resolver);
        });
    }

    /**
     * Submit a user response. Resolves all pending awaiters and broadcasts an
     * `hil_response` SSE event. Returns null if the request id is unknown.
     */
    async submit(
        requestId: string,
        value: string,
        respondedBy: string,
    ): Promise<HilResponse | null> {
        const req = this.requests.get(requestId);
        if (!req) return null;

        if (req.response) {
            // Idempotent: return the existing response without re-broadcasting.
            return {
                requestId,
                response: req.response.value,
                respondedBy: req.response.respondedBy,
                respondedAt: req.response.respondedAt,
            };
        }

        const respondedAt = new Date();
        req.response = { value, respondedBy, respondedAt };

        const resp: HilResponse = {
            requestId,
            response: value,
            respondedBy,
            respondedAt,
        };

        // Persist + broadcast HIL_RESPONSE before waking waiters so the
        // event is durable before the agent's long-poll returns.
        await AgentTaskEventService.append({
            agentTaskId: req.agentTaskId,
            eventId: randomUUID(),
            type: AgentTaskEventType.HIL_RESPONSE,
            data: {
                requestId,
                agentTaskId: req.agentTaskId,
                response: value,
                respondedBy,
                respondedAt: respondedAt.toISOString(),
            },
        });

        for (const waiter of req.waiters) {
            try {
                waiter(resp);
            }
            catch (err) {
                logger.warn('HIL waiter threw', {
                    requestId,
                    error: err instanceof Error ? err.message : err,
                });
            }
        }
        req.waiters = [];

        // Schedule cleanup
        req.cleanupTimer = setTimeout(() => {
            this.requests.delete(requestId);
        }, HilConnectionManager.CLEANUP_DELAY_MS);

        logger.info('HIL request resolved', {
            requestId,
            agentTaskId: req.agentTaskId,
            respondedBy,
        });

        return resp;
    }

    /**
     * Drop all in-flight HIL requests for an agent task (called when the task
     * fails or completes). Pending awaiters receive a synthetic null response.
     */
    cancelForTask(agentTaskId: string): void {
        for (const [id, req] of this.requests) {
            if (req.agentTaskId === agentTaskId && !req.response) {
                for (const waiter of req.waiters) {
                    try {
                        waiter({
                            requestId: id,
                            response: '',
                            respondedBy: 'system',
                            respondedAt: new Date(),
                        });
                    }
                    catch {
                        // ignore
                    }
                }
                req.waiters = [];
                this.requests.delete(id);
            }
        }
    }
}

export const hilManager = new HilConnectionManager();
