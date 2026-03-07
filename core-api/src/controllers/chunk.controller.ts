import { Response } from 'express';

import { WorkerService } from '@/services/worker.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';
import { ServiceAuthRequest } from '@/types';

export class ChunkController {
    static async getChunkById(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { chunkId } = req.params;
        const organizationId = (req.query.organization_id ??
            req.query.organizationId) as string;

        if (!chunkId) {
            ResponseUtil.error(res, 'Missing required parameter: chunkId', 400);
            return;
        }

        if (!organizationId) {
            ResponseUtil.error(
                res,
                'Missing required query parameter: organizationId',
                400,
            );
            return;
        }

        try {
            const chunk = await WorkerService.getChunkById(
                chunkId,
                organizationId,
            );

            if (!chunk) {
                ResponseUtil.error(res, `Chunk ${chunkId} not found`, 404);
                return;
            }

            ResponseUtil.success(res, chunk);
        }
        catch (error) {
            logger.error('Failed to fetch chunk', {
                error,
                chunkId,
                organizationId,
            });
            ResponseUtil.error(res, 'Failed to fetch chunk', 500);
        }
    }
}
