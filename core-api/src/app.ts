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
                '/api/v1/document/create-document',
                '/api/v1/document/process',
                '/api/v1/document/complete',
                '/api/v1/document/download-url',
                '/api/v1/document/ocr-download-url',
                '/api/v1/document/archive',
            ];
            return serviceRoutes.includes(req.path);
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
