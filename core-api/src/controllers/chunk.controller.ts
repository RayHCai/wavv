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
        const organizationId = req.query.organizationId as string;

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
            const result = await WorkerService.getChunksByIds(
                [chunkId],
                organizationId,
            );

            if (result.not_found.includes(chunkId)) {
                ResponseUtil.error(res, 'Chunk not found', 404);
                return;
            }

            const chunk = result.chunks[0];

            ResponseUtil.success(res, {
                documentId: chunk.document_id,
                chunk,
            });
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
