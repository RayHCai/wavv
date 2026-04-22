/**
 * Parse SSE text format from a fetch ReadableStream.
 * Calls onEvent for each parsed event. When the server emits an `id:`
 * line (used by core-api for the per-task event sequence), it is passed
 * through as the third argument so callers can track `Last-Event-ID` for
 * resumable reconnects — fetch-based consumers don't get the built-in
 * `EventSource` replay behavior.
 */
export function parseSSEStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    onEvent: (event: string, data: string, id?: string) => void,
    onError: (error: Error) => void,
    onClose: () => void,
): void {
    const decoder = new TextDecoder();
    let buffer = '';

    /**
     * Extract the value from an SSE field line. Per the SSE spec, if the
     * character immediately after the colon is a space, it is stripped;
     * otherwise the value starts right after the colon. This handles both
     * `event: value` and `event:value` forms.
     */
    function fieldValue(line: string, field: string): string {
        // line is guaranteed to start with `${field}:`
        const afterColon = line.slice(field.length + 1);
        return afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon;
    }

    function processBuffer() {
        // SSE events are separated by double newlines
        const parts = buffer.split('\n\n');
        // Keep the last incomplete part in the buffer
        buffer = parts.pop() || '';

        for (const part of parts) {
            if (!part.trim()) continue;

            let eventType = 'message';
            let data = '';
            let id: string | undefined;

            for (const line of part.split('\n')) {
                if (line.startsWith('event:')) {
                    eventType = fieldValue(line, 'event');
                } else if (line.startsWith('data:')) {
                    data += fieldValue(line, 'data');
                } else if (line.startsWith('id:')) {
                    id = fieldValue(line, 'id');
                } else if (line.startsWith(':')) {
                    // Comment line (heartbeat), ignore
                }
            }

            if (data) {
                // Capture loop variables before the async dispatch.
                const _event = eventType;
                const _data = data;
                const _id = id;
                // Dispatch each SSE event in its own macrotask so React 18
                // doesn't batch all updates from a replay burst into a
                // single render (which would skip every intermediate state).
                setTimeout(() => onEvent(_event, _data, _id), 0);
            }
        }
    }

    function read() {
        reader
            .read()
            .then(({ done, value }) => {
                if (done) {
                    // Process any remaining buffer
                    if (buffer.trim()) processBuffer();
                    onClose();
                    return;
                }
                buffer += decoder.decode(value, { stream: true });
                processBuffer();
                read();
            })
            .catch(onError);
    }

    read();
}
