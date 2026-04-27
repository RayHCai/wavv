/**
 * PmEmbeddingService — debounced fire-and-forget dispatch of PM entity
 * embedding updates to the worker-service.
 *
 * Option A debouncing: in-memory Map<entityId, setTimeout> with a 3-second
 * coalesce window.  Rapid edits to the same entity within the window only
 * trigger one worker call with the latest data.
 */

import { config } from '../config/env';
import { logger } from '../utils/logger';

// Debounce window in milliseconds
const DEBOUNCE_MS = 3_000;

interface PendingEmbed {
    timer: ReturnType<typeof setTimeout>;
    entityType: string;
    organizationId: string;
    data: Record<string, unknown>;
}

// In-memory debounce map: entityId → pending timer + latest data
const _pending = new Map<string, PendingEmbed>();

function _workerBaseUrl(): string {
    const raw = config.workerService.baseUrl;
    return raw.endsWith('/') ? raw : `${raw}/`;
}

async function _fireEmbed(
    entityId: string,
    entityType: string,
    organizationId: string,
    data: Record<string, unknown>,
): Promise<void> {
    const url = `${_workerBaseUrl()}api/v1/tasks/pm-embed`;
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Service-Secret': config.auth.workerServiceSecret,
            },
            body: JSON.stringify({
                entity_id: entityId,
                entity_type: entityType,
                organization_id: organizationId,
                data,
            }),
        });

        if (!response.ok) {
            const text = await response.text();
            logger.error('PM embed request failed', {
                entityId,
                entityType,
                status: response.status,
                body: text,
            });
        }
        else {
            logger.info('PM embed dispatched', { entityId, entityType });
        }
    }
    catch (error) {
        // Fire-and-forget — log but don't throw
        logger.error('PM embed request error', {
            entityId,
            entityType,
            error: error instanceof Error ? error.message : String(error),
        });
    }
}

async function _fireDelete(
    entityId: string,
    entityType: string,
    organizationId: string,
): Promise<void> {
    const url = `${_workerBaseUrl()}api/v1/tasks/pm-delete`;
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Service-Secret': config.auth.workerServiceSecret,
            },
            body: JSON.stringify({
                entity_id: entityId,
                entity_type: entityType,
                organization_id: organizationId,
            }),
        });

        if (!response.ok) {
            const text = await response.text();
            logger.error('PM delete request failed', {
                entityId,
                entityType,
                status: response.status,
                body: text,
            });
        }
        else {
            logger.info('PM delete dispatched', { entityId, entityType });
        }
    }
    catch (error) {
        logger.error('PM delete request error', {
            entityId,
            entityType,
            error: error instanceof Error ? error.message : String(error),
        });
    }
}

export class PmEmbeddingService {
    /**
     * Schedule a debounced embedding upsert for a PM entity.
     *
     * If the same entityId is scheduled again within DEBOUNCE_MS, the previous
     * timer is cancelled and a new one is set with the latest data.
     */
    static scheduleEmbed(
        entityId: string,
        entityType: 'project' | 'task' | 'comment',
        organizationId: string,
        data: Record<string, unknown>,
    ): void {
        const existing = _pending.get(entityId);
        if (existing) {
            clearTimeout(existing.timer);
        }

        const timer = setTimeout(() => {
            _pending.delete(entityId);
            _fireEmbed(entityId, entityType, organizationId, data).catch(
                () => {},
            );
        }, DEBOUNCE_MS);

        _pending.set(entityId, {
            timer,
            entityType,
            organizationId,
            data,
        });
    }

    /**
     * Immediately dispatch an embedding upsert — no debounce.
     * Used by bulk operations (e.g. admin re-embed-all) where the debounce
     * window adds unnecessary delay with no benefit.
     */
    static fireImmediate(
        entityId: string,
        entityType: 'project' | 'task' | 'comment',
        organizationId: string,
        data: Record<string, unknown>,
    ): void {
        _fireEmbed(entityId, entityType, organizationId, data).catch(() => {});
    }

    /**
     * Send multiple entities to the batch endpoint in one HTTP call.
     * Used by admin re-embed to avoid N individual round-trips.
     */
    static async fireBatch(
        entities: Array<{
            entityId: string;
            entityType: 'project' | 'task' | 'comment';
            data: Record<string, unknown>;
        }>,
        organizationId: string,
    ): Promise<void> {
        const url = `${_workerBaseUrl()}api/v1/tasks/pm-embed-batch`;
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Service-Secret': config.auth.workerServiceSecret,
                },
                body: JSON.stringify({
                    organization_id: organizationId,
                    entities: entities.map((e) => ({
                        entity_id: e.entityId,
                        entity_type: e.entityType,
                        data: e.data,
                    })),
                }),
            });

            if (!response.ok) {
                const text = await response.text();
                logger.error('PM embed batch request failed', {
                    organizationId,
                    entityCount: entities.length,
                    status: response.status,
                    body: text,
                });
            }
            else {
                logger.info('PM embed batch dispatched', {
                    organizationId,
                    entityCount: entities.length,
                });
            }
        }
        catch (error) {
            logger.error('PM embed batch request error', {
                organizationId,
                entityCount: entities.length,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /**
     * Immediately dispatch a deletion (no debounce needed for deletes).
     */
    static scheduleDelete(
        entityId: string,
        entityType: 'project' | 'task' | 'comment',
        organizationId: string,
    ): void {
        // Cancel any pending embed for this entity
        const existing = _pending.get(entityId);
        if (existing) {
            clearTimeout(existing.timer);
            _pending.delete(entityId);
        }

        _fireDelete(entityId, entityType, organizationId).catch(() => {});
    }
}
