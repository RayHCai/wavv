import { randomUUID } from 'crypto';
import { AgentTaskEventType } from '@prisma/client';
import { AgentTaskEventService } from '@/services/agent-task-event.service';
import { logger } from '@/utils/logger';
import {
    getRedisPublisher,
    getRedisSubscriber,
    getRedisClient,
} from '@/lib/redis';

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

/** Shape stored in Redis (no waiters/timers — those are process-local). */
interface StoredHilRequest {
    requestId: string;
    agentTaskId: string;
    question: string;
    options?: string[];
    metadata?: Record<string, unknown>;
    createdAt: string;
    response?: { value: string; respondedBy: string; respondedAt: string };
}

const HIL_KEY_PREFIX = 'hil:request:';
const HIL_RESPONSE_CHANNEL_PREFIX = 'hil:response:';
const HIL_CANCEL_CHANNEL_PREFIX = 'hil:cancel:';
const HIL_TTL_SECONDS = 3600; // 1 hour

/**
 * Hybrid Human-In-the-Loop (HIL) request manager — local waiters + Redis.
 *
 * Lifecycle:
 *  1. Agent runtime POSTs `/agent-tasks/:id/hil-requests` to register a question.
 *     The manager stores it (locally + Redis), broadcasts an `hil_request` SSE event
 *     to the subscribed user, and returns a requestId to the agent.
 *  2. The agent then long-polls `/agent-tasks/:id/hil-requests/:requestId/await`.
 *     The HTTP handler calls `wait()` which returns a Promise that resolves
 *     when the user replies, or null on timeout.
 *  3. The user replies via `/agent-tasks/:id/hil-requests/:requestId/respond`.
 *     `submit()` publishes via Redis so all instances can resolve their waiters.
 *
 * Falls back to local-only when REDIS_URL is not set.
 */
class HilConnectionManager {
    private requests = new Map<string, PendingHilRequest>();
    private redisAvailable = false;

    private static readonly CLEANUP_DELAY_MS = 5 * 60 * 1000;

    constructor() {
        this.initRedis();
    }

    private initRedis(): void {
        const sub = getRedisSubscriber();
        if (!sub) {
            logger.info(
                'HIL manager running in local-only mode (no REDIS_URL)',
            );
            return;
        }

        sub.on('message', (channel: string, message: string) => {
            try {
                if (channel.startsWith(HIL_RESPONSE_CHANNEL_PREFIX)) {
                    const requestId = channel.slice(
                        HIL_RESPONSE_CHANNEL_PREFIX.length,
                    );
                    const data = JSON.parse(message) as {
                        response: string;
                        respondedBy: string;
                        respondedAt: string;
                    };
                    this.resolveLocalWaiters(requestId, {
                        requestId,
                        response: data.response,
                        respondedBy: data.respondedBy,
                        respondedAt: new Date(data.respondedAt),
                    });
                }
                else if (channel.startsWith(HIL_CANCEL_CHANNEL_PREFIX)) {
                    const agentTaskId = channel.slice(
                        HIL_CANCEL_CHANNEL_PREFIX.length,
                    );
                    this.cancelLocalWaiters(agentTaskId);
                }
            }
            catch (err) {
                logger.error('HIL Redis message parse error', {
                    channel,
                    error: err instanceof Error ? err.message : err,
                });
            }
        });

        this.redisAvailable = true;
        logger.info('HIL manager running with Redis pub/sub');
    }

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

        // Store in Redis for cross-instance lookup
        if (this.redisAvailable) {
            const redis = getRedisClient();
            if (redis) {
                const stored: StoredHilRequest = {
                    requestId,
                    agentTaskId,
                    question,
                    options,
                    metadata,
                    createdAt: req.createdAt.toISOString(),
                };
                await redis
                    .set(
                        `${HIL_KEY_PREFIX}${requestId}`,
                        JSON.stringify(stored),
                        'EX',
                        HIL_TTL_SECONDS,
                    )
                    .catch((err) => {
                        logger.error('HIL Redis SET error', {
                            requestId,
                            error: err instanceof Error ? err.message : err,
                        });
                    });
            }

            // Subscribe so this instance receives the response/cancel signals
            const sub = getRedisSubscriber();
            if (sub) {
                await Promise.all([
                    sub.subscribe(`${HIL_RESPONSE_CHANNEL_PREFIX}${requestId}`),
                    sub.subscribe(`${HIL_CANCEL_CHANNEL_PREFIX}${agentTaskId}`),
                ]).catch((err) => {
                    logger.error('HIL Redis subscribe error', {
                        requestId,
                        error: err instanceof Error ? err.message : err,
                    });
                });
            }
        }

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
     * Get a request, checking Redis if not found locally.
     */
    async getFromRedis(requestId: string): Promise<StoredHilRequest | null> {
        if (!this.redisAvailable) return null;
        const redis = getRedisClient();
        if (!redis) return null;

        try {
            const raw = await redis.get(`${HIL_KEY_PREFIX}${requestId}`);
            if (!raw) return null;
            return JSON.parse(raw) as StoredHilRequest;
        }
        catch (err) {
            logger.error('HIL Redis GET error', {
                requestId,
                error: err instanceof Error ? err.message : err,
            });
            return null;
        }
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
     * Submit a user response. Resolves all pending awaiters across all
     * instances (via Redis pub/sub) and broadcasts an `hil_response` SSE event.
     * Returns null if the request id is unknown.
     */
    async submit(
        requestId: string,
        value: string,
        respondedBy: string,
    ): Promise<HilResponse | null> {
        // Try local first, then Redis
        const req = this.requests.get(requestId);
        let agentTaskId: string;

        if (req) {
            if (req.response) {
                // Idempotent: return the existing response without re-broadcasting.
                return {
                    requestId,
                    response: req.response.value,
                    respondedBy: req.response.respondedBy,
                    respondedAt: req.response.respondedAt,
                };
            }
            agentTaskId = req.agentTaskId;
        }
        else if (this.redisAvailable) {
            // Request may live on another instance — look it up in Redis
            const stored = await this.getFromRedis(requestId);
            if (!stored) return null;

            if (stored.response) {
                return {
                    requestId,
                    response: stored.response.value,
                    respondedBy: stored.response.respondedBy,
                    respondedAt: new Date(stored.response.respondedAt),
                };
            }
            agentTaskId = stored.agentTaskId;
        }
        else {
            return null;
        }

        const respondedAt = new Date();

        // Update local state if we have it
        if (req) {
            req.response = { value, respondedBy, respondedAt };
        }

        const resp: HilResponse = {
            requestId,
            response: value,
            respondedBy,
            respondedAt,
        };

        // Update Redis KV
        if (this.redisAvailable) {
            const redis = getRedisClient();
            if (redis) {
                try {
                    const raw = await redis.get(
                        `${HIL_KEY_PREFIX}${requestId}`,
                    );
                    if (raw) {
                        const stored = JSON.parse(raw) as StoredHilRequest;
                        stored.response = {
                            value,
                            respondedBy,
                            respondedAt: respondedAt.toISOString(),
                        };
                        await redis.set(
                            `${HIL_KEY_PREFIX}${requestId}`,
                            JSON.stringify(stored),
                            'EX',
                            HIL_TTL_SECONDS,
                        );
                    }
                }
                catch (err) {
                    logger.error('HIL Redis update error', {
                        requestId,
                        error: err instanceof Error ? err.message : err,
                    });
                }
            }
        }

        // Persist + broadcast HIL_RESPONSE before waking waiters so the
        // event is durable before the agent's long-poll returns.
        await AgentTaskEventService.append({
            agentTaskId,
            eventId: randomUUID(),
            type: AgentTaskEventType.HIL_RESPONSE,
            data: {
                requestId,
                agentTaskId,
                response: value,
                respondedBy,
                respondedAt: respondedAt.toISOString(),
            },
        });

        // Publish via Redis so all instances resolve their waiters
        if (this.redisAvailable) {
            const pub = getRedisPublisher();
            if (pub) {
                await pub
                    .publish(
                        `${HIL_RESPONSE_CHANNEL_PREFIX}${requestId}`,
                        JSON.stringify({
                            response: value,
                            respondedBy,
                            respondedAt: respondedAt.toISOString(),
                        }),
                    )
                    .catch((err) => {
                        logger.error('HIL Redis publish error', {
                            requestId,
                            error: err instanceof Error ? err.message : err,
                        });
                        // Fall back to local resolution
                        this.resolveLocalWaiters(requestId, resp);
                    });

                // Unsubscribe from response channel
                const sub = getRedisSubscriber();
                sub?.unsubscribe(
                    `${HIL_RESPONSE_CHANNEL_PREFIX}${requestId}`,
                ).catch(() => {});
            }
            else {
                // Redis unavailable — resolve locally
                this.resolveLocalWaiters(requestId, resp);
            }
        }
        else {
            // No Redis — resolve locally
            this.resolveLocalWaiters(requestId, resp);
        }

        // Schedule cleanup
        if (req) {
            req.cleanupTimer = setTimeout(() => {
                this.requests.delete(requestId);
            }, HilConnectionManager.CLEANUP_DELAY_MS);
        }
        if (this.redisAvailable) {
            const redis = getRedisClient();
            setTimeout(() => {
                redis?.del(`${HIL_KEY_PREFIX}${requestId}`).catch(() => {});
            }, HilConnectionManager.CLEANUP_DELAY_MS);
        }

        logger.info('HIL request resolved', {
            requestId,
            agentTaskId,
            respondedBy,
        });

        return resp;
    }

    /**
     * Drop all in-flight HIL requests for an agent task (called when the task
     * fails or completes). Pending awaiters receive a synthetic null response.
     */
    cancelForTask(agentTaskId: string): void {
        // Publish cancellation via Redis so all instances cancel
        if (this.redisAvailable) {
            const pub = getRedisPublisher();
            pub?.publish(
                `${HIL_CANCEL_CHANNEL_PREFIX}${agentTaskId}`,
                JSON.stringify({ agentTaskId }),
            ).catch((err) => {
                logger.error('HIL Redis cancel publish error', {
                    agentTaskId,
                    error: err instanceof Error ? err.message : err,
                });
                // Fall back to local cancellation
                this.cancelLocalWaiters(agentTaskId);
            });
            return;
        }

        // No Redis — cancel locally
        this.cancelLocalWaiters(agentTaskId);
    }

    /** Resolve all local waiters for a request. */
    private resolveLocalWaiters(requestId: string, resp: HilResponse): void {
        const req = this.requests.get(requestId);
        if (!req) return;

        if (!req.response) {
            req.response = {
                value: resp.response,
                respondedBy: resp.respondedBy,
                respondedAt: resp.respondedAt,
            };
        }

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
    }

    /** Cancel all local waiters for a task. */
    private cancelLocalWaiters(agentTaskId: string): void {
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
