import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export type ActionType =
    | 'CREATED'
    | 'UPDATED'
    | 'DELETED'
    | 'ARCHIVED'
    | 'RESOLVED'
    | 'MEMBER_ADDED'
    | 'MEMBER_REMOVED'
    | 'MEMBER_ROLE_CHANGED'
    | 'PROJECT_LOCKED'
    | 'PROJECT_UNLOCKED';
export type ActionEntityType =
    | 'TASK'
    | 'PROJECT'
    | 'WORKSPACE'
    | 'COMMENT'
    | 'CUSTOM_FIELD'
    | 'ORGANIZATION';

export type ActionChanges = Record<string, { from: any; to: any }>;

export interface CreateActionParams {
    type: ActionType;
    entityType: ActionEntityType;
    entityId: string;
    changes: ActionChanges;
    userId?: string;
    actorLabel?: string;
    organizationId: string;
}

const ACTION_USER_SELECT = {
    id: true,
    firstName: true,
    lastName: true,
    email: true,
};

export class ActionService {
    /**
     * Create an action record. Accepts an optional transaction client
     * so it can be called within existing transactions.
     */
    static async createAction(
        params: CreateActionParams,
        tx?: Prisma.TransactionClient,
    ) {
        const client = tx ?? prisma;
        try {
            const action = await client.action.create({
                data: {
                    type: params.type,
                    entityType: params.entityType,
                    entityId: params.entityId,
                    changes: params.changes as any,
                    userId: params.userId ?? null,
                    actorLabel: params.actorLabel ?? null,
                    organizationId: params.organizationId,
                },
            });

            logger.info('Action recorded', {
                actionId: action.id,
                type: params.type,
                entityType: params.entityType,
                entityId: params.entityId,
                userId: params.userId ?? null,
                actorLabel: params.actorLabel ?? null,
            });

            return action;
        }
        catch (error) {
            logger.error('Failed to record action', { error, params });
            throw error;
        }
    }

    /**
     * Get all actions for a specific entity
     */
    static async getActionsByEntity(
        entityType: ActionEntityType,
        entityId: string,
    ) {
        try {
            return await prisma.action.findMany({
                where: { entityType, entityId },
                include: {
                    user: { select: ACTION_USER_SELECT },
                },
                orderBy: { createdAt: 'desc' },
            });
        }
        catch (error) {
            logger.error('Error fetching actions by entity', {
                error,
                entityType,
                entityId,
            });
            throw error;
        }
    }

    /**
     * Get all actions for an organization (activity feed)
     */
    static async getActionsByOrganization(
        organizationId: string,
        options?: { limit?: number; cursor?: string },
    ) {
        try {
            return await prisma.action.findMany({
                where: { organizationId },
                include: {
                    user: { select: ACTION_USER_SELECT },
                },
                orderBy: { createdAt: 'desc' },
                take: options?.limit ?? 50,
                ...(options?.cursor
                    ? { cursor: { id: options.cursor }, skip: 1 }
                    : {}),
            });
        }
        catch (error) {
            logger.error('Error fetching actions by organization', {
                error,
                organizationId,
            });
            throw error;
        }
    }
}
