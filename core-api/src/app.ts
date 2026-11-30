import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { config } from '@/config/env';
import { requestLogger } from '@/middleware/requestLogger';
import { errorHandler, notFoundHandler } from '@/middleware/errorHandler';
import routes from '@/routes';

export function createApp(): Application {
    const app = express();

    // Trust proxy (required when behind reverse proxy/load balancer)
    app.set('trust proxy', 1);

    // Security middleware
    app.use(helmet());
    app.use(
        cors({
            origin: config.cors.origin,
            credentials: true,
        }),
    );

    // Rate limiting
    const limiter = rateLimit({
        windowMs: config.rateLimit.windowMs,
        max: config.rateLimit.max,
        message: {
            error: 'Too many requests from this IP, please try again later.',
        },
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req) => {
            // Exempt service-to-service routes from rate limiting (all routes with requireServiceAuth)
            const serviceRoutes = [
                // Document service routes
                '/v1/documents/create-document',
                '/v1/documents/process',
                '/v1/documents/complete',
                '/v1/documents/download-url',
                '/v1/documents/ocr-download-url',
                // Internal auth service routes
                '/v1/internal/auth/sharepoint-token',
                // Internal signed-url routes
                '/v1/internal/signed-url/upload',
                '/v1/internal/signed-url/download',
                '/v1/internal/signed-url/delete-batch',
            ];

            // Service routes with prefix patterns
            const servicePrefixes = [
                '/v1/jobs/parent/', // GET parent job by SharePoint site or document
                '/v1/jobs/by-document/', // GET check active job for document
                '/v1/sharepoint/sites/', // GET SharePoint site by ID
            ];

            // Check exact matches
            if (serviceRoutes.includes(req.path)) {
                return true;
            }

            // Check if path matches service job creation
            if (req.path === '/v1/jobs/' || req.path === '/v1/jobs') {
                return true; // POST create service job
            }

            // Check for bulk status update
            if (req.path === '/v1/jobs/bulk-status') {
                return true; // PATCH bulk update job statuses
            }

            // Check if path starts with any service prefix
            if (servicePrefixes.some((prefix) => req.path.startsWith(prefix))) {
                return true;
            }

            // Check for job status update pattern (e.g., /v1/jobs/123/status)
            if (req.path.match(/^\/v1\/jobs\/[^/]+\/status$/)) {
                return true;
            }

            // Check for chat response update pattern (e.g., /v1/chats/123/response)
            if (req.path.match(/^\/v1\/chats\/[^/]+\/response$/)) {
                return true;
            }

            return false;
        },
    });
    app.use('/api/', limiter);

    // Handle BigInt serialization (Prisma returns BigInt for fields like filesize)
    app.set('json replacer', (_key: string, value: unknown) =>
        typeof value === 'bigint' ? Number(value) : value,
    );

    // Body parsing middleware
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));

    // Request logging
    app.use(requestLogger);

    // Routes
    app.use('/api', routes);

    // 404 handler
    app.use(notFoundHandler);

    // Error handler (must be last)
    app.use(errorHandler);

    return app;
}
