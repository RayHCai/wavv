import { type ToolUseEvent } from '@/hooks/useAgentTaskSSE';
import { type Turn } from '@/components/chat/ChatTurn';
import { agentTaskApi } from '@/lib/api';

// Shape of a persisted AgentTaskEvent returned by the events API.
interface PersistedEvent {
    id: string;
    agentTaskId: string;
    eventId: string;
    sequence: number;
    type: string;
    data: Record<string, unknown>;
    createdAt: string;
}

export interface ReconstructedReasoning {
    toolUses: ToolUseEvent[];
    reasoningText: string;
    thinkingDuration: number;
}

/**
 * Replay persisted AgentTaskEvents into the same shape produced by the
 * live SSE hook (useAgentTaskSSE). This mirrors the event-handling logic
 * in useAgentTaskSSE so the rendering components receive identical data.
 */
export function reconstructFromEvents(
    events: PersistedEvent[],
): ReconstructedReasoning {
    let reasoningText = '';
    const toolUses: ToolUseEvent[] = [];

    let firstThinkingMs: number | null = null;
    let reasoningEndMs: number | null = null;

    for (const event of events) {
        const payload = event.data;
        const ts = new Date(event.createdAt).getTime();

        switch (event.type) {
            case 'THINKING':
                if (firstThinkingMs === null) firstThinkingMs = ts;
                break;

            case 'REASONING':
                if (firstThinkingMs === null) firstThinkingMs = ts;
                reasoningText += (payload.text as string) || '';
                break;

            case 'TOOL_USE': {
                // First non-thinking event ends the thinking phase
                if (firstThinkingMs !== null && reasoningEndMs === null) {
                    reasoningEndMs = ts;
                }
                toolUses.push({
                    tool_use_id: payload.tool_use_id as string | undefined,
                    tool: ((payload.tool_name ?? payload.tool) as string) || '',
                    displayName:
                        (payload.display_name as string | undefined) ??
                        undefined,
                    input: payload.input,
                    timestamp: (payload.timestamp as string) || event.createdAt,
                });
                break;
            }

            case 'TOOL_RESULT': {
                const id = payload.tool_use_id as string | undefined;
                let matched = false;
                for (const t of toolUses) {
                    if (matched) break;
                    const isMatch = id ? t.tool_use_id === id : !t.result;
                    if (!isMatch) continue;
                    matched = true;
                    t.result = {
                        content:
                            ((payload.content_preview ??
                                payload.content) as string) || '',
                        is_error: Boolean(payload.is_error),
                        truncated: Boolean(payload.truncated),
                    };
                }
                break;
            }

            case 'CONTENT_DELTA':
            case 'DONE':
                // These mark the end of the thinking phase
                if (firstThinkingMs !== null && reasoningEndMs === null) {
                    reasoningEndMs = ts;
                }
                break;
        }
    }

    // Compute thinking duration from event timestamps
    let thinkingDuration = 0;
    if (firstThinkingMs !== null) {
        const endMs = reasoningEndMs ?? firstThinkingMs;
        const seconds = Math.round((endMs - firstThinkingMs) / 1000);
        thinkingDuration = Math.max(1, seconds);
    }

    return { reasoningText, toolUses, thinkingDuration };
}

/**
 * Enrich an array of Turns by fetching persisted events for completed
 * turns that lack reasoning/tool data. Returns a new array with the
 * enriched turns; unchanged turns are passed through by reference.
 */
export async function enrichTurnsWithEvents(
    turns: Turn[],
    getToken: () => Promise<string | null>,
): Promise<Turn[]> {
    const token = await getToken();
    if (!token) return turns;

    // Only fetch events for completed turns that aren't already enriched
    const toEnrich = turns.filter(
        (t) =>
            t.agentTaskId &&
            t.response !== null &&
            t.toolUses === undefined &&
            t.reasoningText === undefined,
    );

    if (toEnrich.length === 0) return turns;

    const results = await Promise.allSettled(
        toEnrich.map(async (turn) => {
            const res = await agentTaskApi.getTaskEvents(
                token,
                turn.agentTaskId!,
            );
            return {
                agentTaskId: turn.agentTaskId!,
                ...reconstructFromEvents(
                    (res.data?.events ?? []) as PersistedEvent[],
                ),
            };
        }),
    );

    // Build a lookup of successful reconstructions
    const enrichMap = new Map<string, ReconstructedReasoning>();
    for (const r of results) {
        if (r.status === 'fulfilled') {
            const { agentTaskId, ...data } = r.value;
            // Only add if there's actual reasoning/tool data
            if (data.reasoningText || data.toolUses.length > 0) {
                enrichMap.set(agentTaskId, data);
            }
        }
    }

    if (enrichMap.size === 0) return turns;

    return turns.map((t) => {
        const enrichment = t.agentTaskId
            ? enrichMap.get(t.agentTaskId)
            : undefined;
        return enrichment ? { ...t, ...enrichment } : t;
    });
}
