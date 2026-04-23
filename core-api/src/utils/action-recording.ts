import { Prisma } from '@prisma/client';
import {
    ActionService,
    ActionEntityType,
    ActionChanges,
} from '@/services/action.service';
import {
    computeChanges,
    computeCreateChanges,
    computeDeleteChanges,
} from '@/utils/action-helpers';
import { ActorContext } from '@/types';

interface RecordActionBase {
    entityType: ActionEntityType;
    entityId: string;
    actor: ActorContext;
    tx?: Prisma.TransactionClient;
}

/**
 * Record a CREATED action.
 */
export async function recordCreateAction(
    opts: RecordActionBase & {
        entity: Record<string, any>;
        fields: string[];
    },
) {
    const changes = computeCreateChanges(opts.entity, opts.fields);
    await ActionService.createAction(
        {
            type: 'CREATED',
            entityType: opts.entityType,
            entityId: opts.entityId,
            changes,
            userId: opts.actor.userId,
            actorLabel: opts.actor.actorLabel,
            organizationId: opts.actor.organizationId,
        },
        opts.tx,
    );
}

/**
 * Record an UPDATED action if any tracked fields actually changed.
 * Returns the changes object if recorded, null if no changes detected.
 */
export async function recordUpdateAction(
    opts: RecordActionBase & {
        previousState: Record<string, any>;
        updateParams: Record<string, any>;
        fields: string[];
    },
): Promise<ActionChanges | null> {
    const changes = computeChanges(
        opts.previousState,
        opts.updateParams,
        opts.fields,
    );
    if (!changes) return null;
    await ActionService.createAction(
        {
            type: 'UPDATED',
            entityType: opts.entityType,
            entityId: opts.entityId,
            changes,
            userId: opts.actor.userId,
            actorLabel: opts.actor.actorLabel,
            organizationId: opts.actor.organizationId,
        },
        opts.tx,
    );
    return changes;
}

/**
 * Record a DELETED action.
 */
export async function recordDeleteAction(
    opts: RecordActionBase & {
        entity: Record<string, any>;
        fields: string[];
    },
) {
    const changes = computeDeleteChanges(opts.entity, opts.fields);
    await ActionService.createAction(
        {
            type: 'DELETED',
            entityType: opts.entityType,
            entityId: opts.entityId,
            changes,
            userId: opts.actor.userId,
            actorLabel: opts.actor.actorLabel,
            organizationId: opts.actor.organizationId,
        },
        opts.tx,
    );
}
