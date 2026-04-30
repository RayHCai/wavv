import { Response } from 'express';
import { ServiceAuthRequest, ErrorCode } from '@/types';
import { PmSearchService, PmEntityType } from '@/services/pm-search.service';
import { ResponseUtil } from '@/utils/response';
import { handleControllerError } from '@/utils/controller-helpers';

const VALID_SEARCH_TYPES = ['project', 'task', 'comment'] as const;
const VALID_ENTITY_TYPES = [
    'project',
    'task',
    'comment',
    'task_comments',
] as const;

export class PmSearchController {
    /**
     * GET /api/v1/pm/search?q=...&entity_type=...&project_id=...&limit=20
     */
    static async search(req: ServiceAuthRequest, res: Response) {
        const { q, entity_type, project_id, limit } = req.query;

        if (!q || typeof q !== 'string' || q.trim().length === 0) {
            return ResponseUtil.error(
                res,
                'Query parameter "q" is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (entity_type && !VALID_SEARCH_TYPES.includes(entity_type as any)) {
            return ResponseUtil.error(
                res,
                `Invalid entity_type. Expected: ${VALID_SEARCH_TYPES.join(', ')}`,
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        const parsedLimit = limit ? parseInt(limit as string, 10) : undefined;
        if (
            parsedLimit !== undefined &&
            (isNaN(parsedLimit) || parsedLimit < 1 || parsedLimit > 100)
        ) {
            return ResponseUtil.error(
                res,
                'Limit must be a number between 1 and 100',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const organizationId = req.authContext!.organizationId;

            const data = await PmSearchService.search({
                query: q.trim(),
                organizationId,
                entityType: entity_type as any,
                projectId: project_id as string | undefined,
                limit: parsedLimit,
            });

            return ResponseUtil.success(res, data);
        }
        catch (error) {
            return handleControllerError(res, error, 'search PM objects', {
                query: q,
            });
        }
    }

    /**
     * GET /api/v1/pm/entity?type=project&id=...
     */
    static async getEntity(req: ServiceAuthRequest, res: Response) {
        const { type, id } = req.query;

        if (!type || !VALID_ENTITY_TYPES.includes(type as any)) {
            return ResponseUtil.error(
                res,
                `Query parameter "type" is required. Expected: ${VALID_ENTITY_TYPES.join(', ')}`,
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        if (!id || typeof id !== 'string') {
            return ResponseUtil.error(
                res,
                'Query parameter "id" is required',
                400,
                ErrorCode.VALIDATION_ERROR,
            );
        }

        try {
            const organizationId = req.authContext!.organizationId;

            const data = await PmSearchService.getEntity({
                entityType: type as PmEntityType,
                entityId: id,
                organizationId,
            });

            if (!data) {
                return ResponseUtil.error(
                    res,
                    `${type} not found`,
                    404,
                    ErrorCode.NOT_FOUND,
                );
            }

            return ResponseUtil.success(res, data);
        }
        catch (error) {
            return handleControllerError(res, error, 'fetch PM entity', {
                type,
                id,
            });
        }
    }
}
