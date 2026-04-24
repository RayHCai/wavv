import Redis from 'ioredis';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

let publisher: Redis | null = null;
let subscriber: Redis | null = null;
let client: Redis | null = null;

function createConnection(role: string): Redis | null {
    const url = config.redis.url;
    if (!url) return null;

    const conn = new Redis(url, {
        retryStrategy(times) {
            if (times > 10) return null; // stop retrying
            return Math.min(times * 500, 5000);
        },
        maxRetriesPerRequest: 3,
        lazyConnect: false,
    });

    conn.on('connect', () => {
        logger.info(`Redis ${role} connected`);
    });
    conn.on('error', (err) => {
        logger.error(`Redis ${role} error`, { error: err.message });
    });

    return conn;
}

/** Publisher connection — for PUBLISH commands (SSE + HIL). */
export function getRedisPublisher(): Redis | null {
    if (!config.redis.url) return null;
    if (!publisher) {
        publisher = createConnection('publisher');
    }
    return publisher;
}

/** Subscriber connection — enters subscriber mode, receives messages. */
export function getRedisSubscriber(): Redis | null {
    if (!config.redis.url) return null;
    if (!subscriber) {
        subscriber = createConnection('subscriber');
    }
    return subscriber;
}

/** General-purpose connection — SET, GET, DEL for HIL request storage. */
export function getRedisClient(): Redis | null {
    if (!config.redis.url) return null;
    if (!client) {
        client = createConnection('client');
    }
    return client;
}

/** Graceful shutdown — disconnect all Redis connections. */
export async function disconnectRedis(): Promise<void> {
    const connections = [
        { name: 'publisher', conn: publisher },
        { name: 'subscriber', conn: subscriber },
        { name: 'client', conn: client },
    ];

    for (const { name, conn } of connections) {
        if (conn) {
            try {
                await conn.quit();
                logger.info(`Redis ${name} disconnected`);
            }
            catch (err) {
                logger.error(`Error disconnecting Redis ${name}`, {
                    error: err instanceof Error ? err.message : err,
                });
            }
        }
    }

    publisher = null;
    subscriber = null;
    client = null;
}
