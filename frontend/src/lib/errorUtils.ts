/** Extract a human-readable message from an unknown error value. */
export function getErrorMessage(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
}
