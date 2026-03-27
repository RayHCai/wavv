import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';
import { AliasType } from '@prisma/client';

export interface CreateEntityAliasParams {
    entityId?: string;
    alias: string;
    documentId: string;
    organizationId: string;
    aliasType: AliasType;
    confidence: number;
}

export class EntityAliasService {
    /**
     * Fetch an alias by exact match on (alias, organizationId, aliasType).
     * Used during ingestion to check if an alias already exists.
     */
    static async fetchByAlias(
        alias: string,
        organizationId: string,
        aliasType: AliasType,
    ) {
        try {
            const entityAlias = await prisma.entityAlias.findUnique({
                where: {
                    alias_organizationId_aliasType: {
                        alias,
                        organizationId,
                        aliasType,
                    },
                },
            });

            return entityAlias;
        }
        catch (error) {
            logger.error('Error fetching entity alias by exact match', {
                error,
                alias,
                organizationId,
                aliasType,
            });
            throw error;
        }
    }

    /**
     * Fuzzy match aliases within an organization and alias type.
     * Used when an exact match fails during ingestion.
     */
    static async matchAlias(
        alias: string,
        organizationId: string,
        aliasType: AliasType,
    ) {
        try {
            const aliases = await prisma.entityAlias.findMany({
                where: {
                    organizationId,
                    aliasType,
                    alias: {
                        contains: alias,
                        mode: 'insensitive',
                    },
                },
                orderBy: { confidence: 'desc' },
            });

            return aliases;
        }
        catch (error) {
            logger.error('Error matching entity alias', {
                error,
                alias,
                organizationId,
                aliasType,
            });
            throw error;
        }
    }

    /**
     * Create a new entity alias.
     * If entityId is not provided, generates a new cuid for the entity.
     */
    static async createAlias(params: CreateEntityAliasParams) {
        try {
            const entityId = params.entityId ?? generateEntityId();

            const entityAlias = await prisma.entityAlias.create({
                data: {
                    entityId,
                    alias: params.alias,
                    documentId: params.documentId,
                    organizationId: params.organizationId,
                    aliasType: params.aliasType,
                    confidence: params.confidence,
                },
            });

            logger.info('Entity alias created', {
                id: entityAlias.id,
                entityId: entityAlias.entityId,
                alias: entityAlias.alias,
                aliasType: entityAlias.aliasType,
            });

            return entityAlias;
        }
        catch (error: any) {
            // Handle unique constraint violation (alias already exists for this org + type)
            if (error.code === 'P2002') {
                logger.warn('Duplicate entity alias', {
                    alias: params.alias,
                    organizationId: params.organizationId,
                    aliasType: params.aliasType,
                });

                const existing = await EntityAliasService.fetchByAlias(
                    params.alias,
                    params.organizationId,
                    params.aliasType,
                );

                return existing;
            }

            logger.error('Error creating entity alias', {
                error,
                params,
            });
            throw error;
        }
    }
}

function generateEntityId(): string {
    return crypto.randomUUID();
}
