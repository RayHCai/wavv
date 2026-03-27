import { Response } from 'express';

import { EntityAliasService } from '@/services/entity-alias.service';
import { ResponseUtil } from '@/utils/response';
import { ServiceAuthRequest } from '@/types';
import { AliasType } from '@prisma/client';

const VALID_ALIAS_TYPES: string[] = Object.values(AliasType);

export class EntityAliasController {
    /**
     * GET /entity-aliases/fetch
     * Exact match check during ingestion.
     * Query params: alias, organizationId, aliasType
     */
    static async fetchByAlias(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { alias, organizationId, aliasType } = req.query;

        if (!alias || !organizationId || !aliasType) {
            ResponseUtil.error(
                res,
                'Missing required query params: alias, organizationId, aliasType',
                400,
            );
            return;
        }

        if (!VALID_ALIAS_TYPES.includes(aliasType as string)) {
            ResponseUtil.error(
                res,
                `Invalid aliasType. Must be one of: ${VALID_ALIAS_TYPES.join(', ')}`,
                400,
            );
            return;
        }

        const entityAlias = await EntityAliasService.fetchByAlias(
            alias as string,
            organizationId as string,
            aliasType as AliasType,
        );

        ResponseUtil.success(res, entityAlias);
    }

    /**
     * GET /entity-aliases/match
     * Fuzzy match when exact fails.
     * Query params: alias, organizationId, aliasType
     */
    static async matchAlias(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const { alias, organizationId, aliasType } = req.query;

        if (!alias || !organizationId || !aliasType) {
            ResponseUtil.error(
                res,
                'Missing required query params: alias, organizationId, aliasType',
                400,
            );
            return;
        }

        if (!VALID_ALIAS_TYPES.includes(aliasType as string)) {
            ResponseUtil.error(
                res,
                `Invalid aliasType. Must be one of: ${VALID_ALIAS_TYPES.join(', ')}`,
                400,
            );
            return;
        }

        const aliases = await EntityAliasService.matchAlias(
            alias as string,
            organizationId as string,
            aliasType as AliasType,
        );

        ResponseUtil.success(res, aliases);
    }

    /**
     * POST /entity-aliases
     * Create a new alias with a resolved or new entity ID.
     * Body: { alias, documentId, organizationId, aliasType, confidence, entityId? }
     */
    static async createAlias(
        req: ServiceAuthRequest,
        res: Response,
    ): Promise<void> {
        const {
            alias,
            documentId,
            organizationId,
            aliasType,
            confidence,
            entityId,
        } = req.body;

        if (
            !alias ||
            !documentId ||
            !organizationId ||
            !aliasType ||
            confidence === undefined
        ) {
            ResponseUtil.error(
                res,
                'Missing required fields: alias, documentId, organizationId, aliasType, confidence',
                400,
            );
            return;
        }

        if (!VALID_ALIAS_TYPES.includes(aliasType)) {
            ResponseUtil.error(
                res,
                `Invalid aliasType. Must be one of: ${VALID_ALIAS_TYPES.join(', ')}`,
                400,
            );
            return;
        }

        if (
            typeof confidence !== 'number' ||
            confidence < 0 ||
            confidence > 1
        ) {
            ResponseUtil.error(
                res,
                'confidence must be a number between 0 and 1',
                400,
            );
            return;
        }

        const entityAlias = await EntityAliasService.createAlias({
            entityId,
            alias,
            documentId,
            organizationId,
            aliasType,
            confidence,
        });

        ResponseUtil.success(res, entityAlias, 201);
    }
}
