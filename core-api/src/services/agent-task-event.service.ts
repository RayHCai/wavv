import { AgentTaskEvent, AgentTaskEventType, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { sseManager } from '@/lib/sse-manager';
import { logger } from '@/utils/logger';

/**
 * Persistence + broadcast for agent task streaming events.
 *
 * Every streamed event (content_delta, tool_use, HIL prompts, …) is
 * appended here as a row in `agent_task_events` and then broadcast to any
 * subscribed SSE clients. The row gives us two things:
 *
 *  1. **Resume** — a reconnecting SSE client replays events with
 *     `sequence > lastEventId`, so page refreshes and dropped
 *     connections don't lose streamed content.
 *  2. **Continuation** — when a run is interrupted, a follow-up
 *     `AgentTask` can be created with `previousTaskId` set; the caller
 *     reads the prior events via {@link AgentTaskEventService.listAll}
 *     and decides how to seed the new run.
 *
 * Single-writer per task: the agent runtime is single-threaded per run,
 * and server-originated events (HIL broadcasts, interrupt marker) also
 * funnel through this class. `sequence` is computed inside a Prisma
 * `$transaction` as `max(sequence) + 1`; the compound unique constraint
 * `(agentTaskId, sequence)` guards the rare race.
 */
export interface AppendEventParams {
    agentTaskId: string;
    /** Client-generated UUID; used to dedupe retried POSTs. */
    eventId: string;
    type: AgentTaskEventType;
    data: unknown;
}

export class AgentTaskEventService {
    /**
     * Persist an event and broadcast it over SSE.
     *
     * Idempotent on `(agentTaskId, eventId)` — a second call with the
     * same id is a no-op that returns the existing row without
     * re-broadcasting. This keeps retries safe even if the agent ever
     * adds retry logic on the POST side.
     */
    static async append(params: AppendEventParams): Promise<AgentTaskEvent> {
        const { agentTaskId, eventId, type, data } = params;

        // Fast-path dedupe. A race where two concurrent appends with the
        // same eventId both miss this check is still caught by the
        // unique constraint; we swallow P2002 and return the existing
        // row below.
        const existing = await prisma.agentTaskEvent.findUnique({
            where: {
                agentTaskId_eventId: { agentTaskId, eventId },
            },
        });
        if (existing) return existing;

        const jsonData =
            data === null || data === undefined
                ? Prisma.JsonNull
                : (data as Prisma.InputJsonValue);

        let created: AgentTaskEvent;
        try {
            created = await prisma.$transaction(async (tx) => {
                const last = await tx.agentTaskEvent.findFirst({
                    where: { agentTaskId },
                    orderBy: { sequence: 'desc' },
                    select: { sequence: true },
                });
                const sequence = (last?.sequence ?? 0) + 1;

                return tx.agentTaskEvent.create({
                    data: {
                        agentTaskId,
                        eventId,
                        sequence,
                        type,
                        data: jsonData,
                    },
                });
            });
        }
        catch (err) {
            // Another writer won the race with the same eventId — return
            // their row. Any other error bubbles.
            if (
                err instanceof Prisma.PrismaClientKnownRequestError &&
                err.code === 'P2002'
            ) {
                const row = await prisma.agentTaskEvent.findUnique({
                    where: {
                        agentTaskId_eventId: { agentTaskId, eventId },
                    },
                });
                if (row) return row;
            }
            throw err;
        }

        sseManager.broadcast(
            agentTaskId,
            AgentTaskEventService.sseEventName(type),
            {
                eventId,
                sequence: created.sequence,
                ...(data && typeof data === 'object' ? data : { value: data }),
            },
            String(created.sequence),
        );

        logger.debug('Appended agent task event', {
            agentTaskId,
            sequence: created.sequence,
            type,
        });

        return created;
    }

    /**
     * Events with `sequence > sinceSeq`, oldest first. Used by the SSE
     * stream handler to replay missed events on reconnect.
     */
    static async listSince(
        agentTaskId: string,
        sinceSeq: number,
    ): Promise<AgentTaskEvent[]> {
        return prisma.agentTaskEvent.findMany({
            where: {
                agentTaskId,
                sequence: { gt: sinceSeq },
            },
            orderBy: { sequence: 'asc' },
        });
    }

    /**
     * Every event for a task, oldest first. Used to seed a continuation
     * task with the prior run's transcript.
     */
    static async listAll(agentTaskId: string): Promise<AgentTaskEvent[]> {
        return prisma.agentTaskEvent.findMany({
            where: { agentTaskId },
            orderBy: { sequence: 'asc' },
        });
    }

    /**
     * Map the DB enum back to the lowercase event names the agent
     * runtime and frontend speak (matches `VALID_STREAM_EVENTS` in
     * agent-task.controller.ts).
     */
    static sseEventName(type: AgentTaskEventType): string {
        return type.toLowerCase();
    }

    /**
     * Map an incoming lowercase event name (e.g. "content_delta") to
     * the DB enum, or null if unrecognized.
     */
    static typeFromEventName(event: string): AgentTaskEventType | null {
        const upper = event.toUpperCase();
        if ((Object.values(AgentTaskEventType) as string[]).includes(upper)) {
            return upper as AgentTaskEventType;
        }
        return null;
    }
}
