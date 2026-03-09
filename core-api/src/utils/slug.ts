/**
 * Generate a URL-friendly slug from a name.
 * Appends a base-36 timestamp suffix to ensure uniqueness.
 */
export function generateSlug(name: string): string {
    return (
        name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .substring(0, 60) +
        '-' +
        Date.now().toString(36)
    );
}
