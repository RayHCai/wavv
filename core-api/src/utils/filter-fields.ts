/**
 * Pick only the allowed fields from a source object, ignoring
 * any keys whose values are `undefined`.
 */
export function filterAllowedFields(
    source: Record<string, any>,
    allowedFields: readonly string[],
): Record<string, any> {
    const result: Record<string, any> = {};
    for (const field of allowedFields) {
        if (source[field] !== undefined) {
            result[field] = source[field];
        }
    }
    return result;
}
