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
                if (line.startsWith('event: ')) {
                    eventType = line.slice(7);
                } else if (line.startsWith('data: ')) {
                    data += line.slice(6);
                } else if (line.startsWith('id: ')) {
                    id = line.slice(4);
                } else if (line.startsWith(':')) {
                    // Comment line (heartbeat), ignore
                }
            }

            if (data) {
                onEvent(eventType, data, id);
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
