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
        message: 'Too many requests from this IP, please try again later.',
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req) => {
            // Exempt service-to-service routes from rate limiting
            const serviceRoutes = [
                '/v1/documents/create-document',
                '/v1/documents/process',
                '/v1/documents/complete',
                '/v1/documents/download-url',
                '/v1/documents/ocr-download-url',
                '/v1/documents/archive',
            ];

            // Service job routes (exact matches and pattern matches)
            const serviceJobPrefixes = [
                '/v1/jobs/parent/', // GET parent job by SharePoint site or document
                '/v1/jobs/bulk-status', // PATCH bulk update job statuses
            ];

            // Check exact matches
            if (serviceRoutes.includes(req.path)) {
                return true;
            }

            // Check if path matches service job patterns
            if (req.path === '/v1/jobs/' || req.path === '/v1/jobs') {
                return true; // POST create service job
            }

            // Check if path starts with any service job prefix
            if (
                serviceJobPrefixes.some((prefix) => req.path.startsWith(prefix))
            ) {
                return true;
            }

            // Check for PATCH /:id/status pattern (e.g., /v1/jobs/123/status)
            if (req.path.match(/^\/v1\/jobs\/[^/]+\/status$/)) {
                return true;
            }

            return false;
        },
    });
    app.use('/api/', limiter);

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
