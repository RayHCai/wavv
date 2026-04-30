/**
 * Format a task number into a human-readable ID like "ABC-001".
 * Returns `null` when the task number is missing.
 */
export function formatTaskId(
    taskNumber: number | null | undefined,
    orgName: string | undefined,
): string | null {
    if (taskNumber === null || taskNumber === undefined) return null;
    const prefix = orgName
        ? orgName
              .replace(/[^a-zA-Z]/g, '')
              .slice(0, 3)
              .toUpperCase() || 'TSK'
        : 'TSK';
    return `${prefix}-${String(taskNumber).padStart(3, '0')}`;
}
