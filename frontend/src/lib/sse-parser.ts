/**
 * Parse SSE text format from a fetch ReadableStream.
 * Calls onEvent for each parsed event.
 */
export function parseSSEStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    onEvent: (event: string, data: string) => void,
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

            for (const line of part.split('\n')) {
                if (line.startsWith('event: ')) {
                    eventType = line.slice(7);
                } else if (line.startsWith('data: ')) {
                    data += line.slice(6);
                } else if (line.startsWith(':')) {
                    // Comment line (heartbeat), ignore
                }
            }

            if (data) {
                onEvent(eventType, data);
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
