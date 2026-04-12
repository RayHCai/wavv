import { Response } from 'express';
import { ServiceAuthRequest } from '@/types';
import { WorkerService } from '@/services/worker.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';

export class RetrievalController {
    /**
     * POST /api/v1/retrieve
     *
     * Agent-auth only. Forwards a RAG retrieval query to the Worker Service
     * and returns the full response (chunks + metadata) verbatim.
     *
     * Body:
     *   - query: string (required, non-empty)
     *   - organization_id: string (required)
     *   - top_k: number (optional — worker picks a default per query type)
     */
    static async retrieve(req: ServiceAuthRequest, res: Response) {
        const {
            query,
            organization_id: bodyOrganizationId,
            top_k: topK,
        } = req.body ?? {};

        // Prefer the organization_id from the authenticated agent task (trusted,
        // stored in DB) over whatever the caller sends in the body.  This
        // prevents the agent runtime from accidentally passing "unknown".
        const organizationId =
            req.agentTask?.organizationId ?? bodyOrganizationId;

        if (typeof query !== 'string' || query.trim().length === 0) {
            return ResponseUtil.error(
                res,
                'Missing or empty required field: query',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (typeof organizationId !== 'string' || organizationId.length === 0) {
            return ResponseUtil.error(
                res,
                'Missing required field: organization_id',
                400,
                'VALIDATION_ERROR',
            );
        }

        if (topK !== undefined && (typeof topK !== 'number' || topK <= 0)) {
            return ResponseUtil.error(
                res,
                'top_k must be a positive number when provided',
                400,
                'VALIDATION_ERROR',
            );
        }

        try {
            const result = await WorkerService.retrieve({
                query,
                organizationId,
                topK,
            });

            // Return the worker payload verbatim so callers see the exact
            // chunks/metadata contract the worker documents.
            return res.status(200).json(result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            logger.error('Retrieval request failed', {
                error: errorMessage,
                organizationId,
            });
            return ResponseUtil.error(
                res,
                `Retrieval failed: ${errorMessage}`,
                502,
                'WORKER_SERVICE_ERROR',
            );
        }
    }
}
