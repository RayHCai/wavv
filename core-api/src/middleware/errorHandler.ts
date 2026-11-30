import { Request, Response, NextFunction } from 'express';

import { ErrorCode } from '@/types';
import { AppError } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { ResponseUtil } from '@/utils/response';

import { config } from '@/config/env';

export function errorHandler(
    err: Error | AppError,
    req: Request,
    res: Response,
    _next: NextFunction,
): void {
    if (err instanceof AppError) {
        logger.error(`AppError: ${err.message}`, err, {
            path: req.path,
            method: req.method,
            code: err.code,
        });

        ResponseUtil.error(
            res,
            err.message,
            err.statusCode,
            err.code,
            config.isDevelopment ? err.details : undefined,
        );
        return;
    }

    // Unhandled errors
    logger.error('Unhandled error:', err, {
        path: req.path,
        method: req.method,
    });

    ResponseUtil.error(
        res,
        config.isProduction ? 'Internal server error' : err.message,
        500,
        ErrorCode.INTERNAL_ERROR,
        config.isDevelopment ? { stack: err.stack } : undefined,
    );
}

export function notFoundHandler(
    req: Request,
    res: Response,
    _next: NextFunction,
): void {
    ResponseUtil.error(
        res,
        `Route ${req.method} ${req.path} not found`,
        404,
        ErrorCode.NOT_FOUND,
    );
}
