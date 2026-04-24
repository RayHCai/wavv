import { Response } from 'express';
import { logger } from '@/utils/logger';
import {
    getRedisPublisher,
    getRedisSubscriber,
    disconnectRedis,
} from '@/lib/redis';

export interface SSEClient {
    res: Response;
    userId: string;
    connectedAt: Date;
}

const SSE_CHANNEL_PREFIX = 'sse:broadcast:';

/**
 * Hybrid SSE connection manager — local connections + Redis pub/sub.
 *
 * Each instance keeps a local Map of streamKey → Set<SSEClient> (Response
 * objects are process-local). When Redis is configured, `broadcast()` publishes
 * to a per-streamKey channel so all instances receive the event and write it
 * to their local clients.
 *
 * Falls back to local-only when REDIS_URL is not set.
 */
class SSEConnectionManager {
    private connections = new Map<string, Set<SSEClient>>();
    private heartbeatInterval: NodeJS.Timeout | null = null;
    private redisAvailable = false;

    constructor() {
        this.heartbeatInterval = setInterval(
            () => this.sendHeartbeats(),
            30_000,
        );
        this.initRedis();
    }

    private initRedis(): void {
        const sub = getRedisSubscriber();
        if (!sub) {
            logger.info(
                'SSE manager running in local-only mode (no REDIS_URL)',
            );
            return;
        }

        sub.on('message', (channel: string, message: string) => {
            if (!channel.startsWith(SSE_CHANNEL_PREFIX)) return;
            try {
                const { streamKey, event, data, id } = JSON.parse(message);
                this.localBroadcast(streamKey, event, data, id);
            }
            catch (err) {
                logger.error('SSE Redis message parse error', {
                    channel,
                    error: err instanceof Error ? err.message : err,
                });
            }
        });

        this.redisAvailable = true;
        logger.info('SSE manager running with Redis pub/sub');
    }

    addClient(streamKey: string, client: SSEClient): void {
        if (!this.connections.has(streamKey)) {
            this.connections.set(streamKey, new Set());

            // Subscribe to Redis channel when first client connects for this key
            if (this.redisAvailable) {
                const sub = getRedisSubscriber();
                sub?.subscribe(`${SSE_CHANNEL_PREFIX}${streamKey}`).catch(
                    (err) => {
                        logger.error('SSE Redis subscribe error', {
                            streamKey,
                            error: err instanceof Error ? err.message : err,
                        });
                    },
                );
            }
        }
        this.connections.get(streamKey)!.add(client);

        logger.debug('SSE client connected', {
            streamKey,
            userId: client.userId,
            totalClients: this.connections.get(streamKey)!.size,
        });
    }

    removeClient(streamKey: string, client: SSEClient): void {
        const clients = this.connections.get(streamKey);
        if (!clients) return;

        clients.delete(client);
        if (clients.size === 0) {
            this.connections.delete(streamKey);

            // Unsubscribe from Redis channel when last client disconnects
            if (this.redisAvailable) {
                const sub = getRedisSubscriber();
                sub?.unsubscribe(`${SSE_CHANNEL_PREFIX}${streamKey}`).catch(
                    (err) => {
                        logger.error('SSE Redis unsubscribe error', {
                            streamKey,
                            error: err instanceof Error ? err.message : err,
                        });
                    },
                );
            }
        }

        logger.debug('SSE client disconnected', {
            streamKey,
            userId: client.userId,
        });
    }

    /**
     * Broadcast an SSE event to all connected clients for a stream key.
     *
     * When Redis is available, publishes to the Redis channel so all instances
     * receive the event. Each instance then writes the SSE payload to its
     * local clients via `localBroadcast()`.
     *
     * Falls back to local-only broadcast when Redis is unavailable.
     */
    broadcast(
        streamKey: string,
        event: string,
        data: unknown,
        id?: string,
    ): void {
        if (this.redisAvailable) {
            const pub = getRedisPublisher();
            if (pub) {
                const channel = `${SSE_CHANNEL_PREFIX}${streamKey}`;
                pub.publish(
                    channel,
                    JSON.stringify({ streamKey, event, data, id }),
                ).catch((err) => {
                    logger.error(
                        'SSE Redis publish error, falling back to local',
                        {
                            streamKey,
                            error: err instanceof Error ? err.message : err,
                        },
                    );
                    this.localBroadcast(streamKey, event, data, id);
                });
                return;
            }
        }

        // No Redis — broadcast locally
        this.localBroadcast(streamKey, event, data, id);
    }

    getClientCount(streamKey: string): number {
        return this.connections.get(streamKey)?.size ?? 0;
    }

    /**
     * Write SSE payload to all local clients for a stream key.
     * Cleans up dead connections on write failure.
     */
    private localBroadcast(
        streamKey: string,
        event: string,
        data: unknown,
        id?: string,
    ): void {
        const clients = this.connections.get(streamKey);
        if (!clients || clients.size === 0) return;

        const idLine = id !== undefined ? `id: ${id}\n` : '';
        const payload = `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

        const deadClients: SSEClient[] = [];
        for (const client of clients) {
            try {
                client.res.write(payload);
            }
            catch {
                deadClients.push(client);
            }
        }

        for (const dead of deadClients) {
            this.removeClient(streamKey, dead);
        }
    }

    private sendHeartbeats(): void {
        for (const [streamKey, clients] of this.connections) {
            const deadClients: SSEClient[] = [];
            for (const client of clients) {
                try {
                    client.res.write(':heartbeat\n\n');
                }
                catch {
                    deadClients.push(client);
                }
            }
            for (const dead of deadClients) {
                this.removeClient(streamKey, dead);
            }
        }
    }

    /**
     * Graceful shutdown — close all connections and disconnect Redis.
     */
    async shutdown(): Promise<void> {
        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }

        for (const [, clients] of this.connections) {
            for (const client of clients) {
                try {
                    client.res.end();
                }
                catch {
                    // ignore
                }
            }
        }
        this.connections.clear();

        if (this.redisAvailable) {
            await disconnectRedis();
            this.redisAvailable = false;
        }
    }
}

export const sseManager = new SSEConnectionManager();
