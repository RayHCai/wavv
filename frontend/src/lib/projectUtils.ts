import { projectApi } from '@/lib/api';

/** Matches CUID-format IDs (e.g. from Prisma's `cuid()`). */
export const CUID_REGEX = /^c[a-z0-9]{20,}$/;

/**
 * Resolve a project slug or CUID to a real project ID.
 * If the value is already a CUID, returns it as-is.
 * Otherwise, fetches all projects to find the matching slug.
 * Returns `null` if the project cannot be found.
 */
export async function resolveProjectId(
    token: string,
    slugOrId: string,
): Promise<string | null> {
    if (CUID_REGEX.test(slugOrId)) return slugOrId;

    const allProjectsRes = await projectApi.getAllProjects(token);
    const matched = (allProjectsRes.data || []).find(
        (p) => p.id === slugOrId || p.slug === slugOrId,
    );
    return matched?.id ?? null;
}
