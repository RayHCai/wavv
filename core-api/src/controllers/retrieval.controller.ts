import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { WorkerService } from '@/services/worker.service';
import { ResponseUtil } from '@/utils/response';
import { logger } from '@/utils/logger';

export class RetrievalController {
    /**
     * POST /api/v1/retrieve/internal
     *
     * Agent-auth only. Forwards a RAG retrieval query to the Worker Service's
     * internal collection (TaxDocuments — client-uploaded documents) and returns
     * the response verbatim.
     */
    static async retrieveInternal(req: ServiceAuthRequest, res: Response) {
        return RetrievalController.handleRetrieve(req, res, 'internal');
    }

    /**
     * POST /api/v1/retrieve/external
     *
     * Agent-auth only. Forwards a RAG retrieval query to the Worker Service's
     * external collection (TaxLibrary — tax research and reference materials)
     * and returns the response verbatim.
     */
    static async retrieveExternal(req: ServiceAuthRequest, res: Response) {
        return RetrievalController.handleRetrieve(req, res, 'external');
    }

    /**
     * POST /api/v1/retrieve/pm
     *
     * Agent-auth only. Forwards a retrieval query to the Worker Service's
     * ProjectManagement collection (projects, tasks, comments).
     */
    static async retrievePm(req: ServiceAuthRequest, res: Response) {
        return RetrievalController.handleRetrieve(req, res, 'pm');
    }

    private static async handleRetrieve(
        req: ServiceAuthRequest,
        res: Response,
        collection: 'internal' | 'external' | 'pm',
    ) {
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
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (typeof organizationId !== 'string' || organizationId.length === 0) {
            return ResponseUtil.error(
                res,
                'Missing required field: organization_id',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (topK !== undefined && (typeof topK !== 'number' || topK <= 0)) {
            return ResponseUtil.error(
                res,
                'top_k must be a positive number when provided',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const params = { query, organizationId, topK };
            const result =
                collection === 'internal'
                    ? await WorkerService.retrieveInternal(params)
                    : collection === 'pm'
                        ? await WorkerService.retrievePm(params)
                        : await WorkerService.retrieveExternal(params);

            // Return the worker payload verbatim so callers see the exact
            // chunks/metadata contract the worker documents.
            return res.status(200).json(result);
        }
        catch (error) {
            const errorMessage =
                error instanceof Error ? error.message : 'Unknown error';
            const statusCode = (error as any)?.statusCode ?? 502;
            logger.error('Retrieval request failed', {
                error: errorMessage,
                collection,
                organizationId,
                statusCode,
            });
            return ResponseUtil.error(
                res,
                `Retrieval failed: ${errorMessage}`,
                statusCode,
                ErrorCode.WORKER_SERVICE_ERROR,
            );
        }
    }
}
