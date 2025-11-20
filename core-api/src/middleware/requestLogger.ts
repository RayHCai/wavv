import { Request, Response, NextFunction } from 'express';
import { logger } from '@/utils/logger';

export const requestLogger = (
    req: Request,
    res: Response,
    next: NextFunction,
): void => {
    const start = Date.now();

    res.on('finish', () => {
        const duration = Date.now() - start;
        const { method, path, ip } = req;
        const { statusCode } = res;

        logger.info(`${method} ${path}`, {
            statusCode,
            duration: `${duration}ms`,
            ip,
        });
    });

    next();
};
