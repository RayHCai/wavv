import { Request, Response } from 'express';
import { ResponseUtil } from '@/utils/response';

export class HealthController {
    static async check(_req: Request, res: Response): Promise<void> {
        const health = {
            status: 'ok',
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            environment: process.env.NODE_ENV,
        };

        ResponseUtil.success(res, health);
    }

    static async ready(_req: Request, res: Response): Promise<void> {
        // Add checks for database, cache, external services, etc.
        // For now, simple ready check
        const ready = {
            status: 'ready',
            checks: {
                database: 'ok', // Add actual DB check here
            },
        };

        ResponseUtil.success(res, ready);
    }
}
