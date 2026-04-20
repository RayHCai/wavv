import { Response } from 'express';
import { logger } from '@/utils/logger';

export interface SSEClient {
    res: Response;
    userId: string;
    connectedAt: Date;
}

/**
 * In-memory SSE connection manager.
 *
 * Maps a stream key (messageId or agentTaskId) to a set of connected SSE clients.
 * The worker/agent service pushes events to core-api, which broadcasts them
 * to all connected clients for that stream key.
 *
 * Note: This is single-instance only. For multi-instance deployments,
 * replace with Redis pub/sub.
 */
class SSEConnectionManager {
    private connections = new Map<string, Set<SSEClient>>();
    private heartbeatInterval: NodeJS.Timeout | null = null;

    constructor() {
        // Send heartbeat every 30s to detect dead connections
        this.heartbeatInterval = setInterval(
            () => this.sendHeartbeats(),
            30_000,
        );
    }

    addClient(streamKey: string, client: SSEClient): void {
        if (!this.connections.has(streamKey)) {
            this.connections.set(streamKey, new Set());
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
        }

        logger.debug('SSE client disconnected', {
            streamKey,
            userId: client.userId,
        });
    }

    /**
     * Broadcast an SSE event to all connected clients for a stream key.
     *
     * Pass `id` to emit an SSE `id:` line — browsers' native EventSource
     * uses it for `Last-Event-ID` on reconnect, and our fetch-based
     * client tracks it to request replay via `?sinceSeq=`.
     */
    broadcast(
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

        // Clean up dead connections
        for (const dead of deadClients) {
            this.removeClient(streamKey, dead);
        }
    }

    getClientCount(streamKey: string): number {
        return this.connections.get(streamKey)?.size ?? 0;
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
     * Graceful shutdown — close all connections.
     */
    shutdown(): void {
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
    }
}

export const sseManager = new SSEConnectionManager();
