/**
 * Compute changes between previous entity state and update params.
 * Only includes fields that are actually changing (not undefined, and different from current).
 */
export function computeChanges(
    previousState: Record<string, any>,
    updateParams: Record<string, any>,
    fieldsToTrack: string[],
): Record<string, { from: any; to: any }> | null {
    const changes: Record<string, { from: any; to: any }> = {};

    for (const field of fieldsToTrack) {
        const newValue = updateParams[field];
        if (newValue === undefined) continue;

        const oldValue = previousState[field] ?? null;
        const normalizedNew = newValue ?? null;

        if (JSON.stringify(oldValue) === JSON.stringify(normalizedNew))
            continue;

        changes[field] = { from: oldValue, to: normalizedNew };
    }

    return Object.keys(changes).length > 0 ? changes : null;
}

/**
 * Build changes object for a CREATED action — all fields go from null to their value.
 */
export function computeCreateChanges(
    entity: Record<string, any>,
    fieldsToTrack: string[],
): Record<string, { from: any; to: any }> {
    const changes: Record<string, { from: any; to: any }> = {};

    for (const field of fieldsToTrack) {
        const value = entity[field];
        if (value !== undefined && value !== null) {
            changes[field] = { from: null, to: value };
        }
    }

    return changes;
}

/**
 * Build changes object for a DELETED action — all fields go from their value to null.
 */
export function computeDeleteChanges(
    entity: Record<string, any>,
    fieldsToTrack: string[],
): Record<string, { from: any; to: any }> {
    const changes: Record<string, { from: any; to: any }> = {};

    for (const field of fieldsToTrack) {
        const value = entity[field];
        if (value !== undefined && value !== null) {
            changes[field] = { from: value, to: null };
        }
    }

    return changes;
}
