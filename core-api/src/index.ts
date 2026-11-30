import { createApp } from '@/app';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { disconnectPrisma } from '@/lib/prisma';
import { destroyS3Client } from '@/lib/s3';
import { sseManager } from '@/lib/sse-manager';

const app = createApp();

const server = app.listen(config.port, () => {
    logger.info(`🚀 Server running on port ${config.port}`, {
        environment: config.env,
        nodeVersion: process.version,
    });
});

// Graceful shutdown
async function gracefulShutdown(signal: string) {
    logger.info(`${signal} received, starting graceful shutdown`);

    server.close(async () => {
        logger.info('HTTP server closed');

        // Close all SSE connections and Redis
        await sseManager.shutdown();

        // Close database connections
        await disconnectPrisma();

        // Destroy S3 client
        destroyS3Client();

        process.exit(0);
    });

    // Force shutdown after 10 seconds
    setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
    }, 10000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason: Error) => {
    logger.error('Unhandled Rejection:', reason);
    throw reason;
});

// Handle uncaught exceptions
process.on('uncaughtException', (error: Error) => {
    logger.error('Uncaught Exception:', error);
    gracefulShutdown('UNCAUGHT_EXCEPTION');
});
