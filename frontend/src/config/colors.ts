/** Deterministic avatar colour palette */
export const AVATAR_COLORS = [
    'bg-emerald-700',
    'bg-teal-600',
    'bg-sky-700',
    'bg-indigo-600',
    'bg-violet-600',
    'bg-rose-600',
    'bg-orange-600',
    'bg-cyan-700',
    'bg-fuchsia-600',
    'bg-lime-700',
] as const;

/** Hash a string ID to a deterministic avatar colour class. */
export function getAvatarColor(id: string): string {
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
        hash = id.charCodeAt(i) + ((hash << 5) - hash);
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

/** Default page size for paginated lists */
export const ITEMS_PER_PAGE = 10;
