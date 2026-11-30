/**
 * Compute the next sequential order value for a model within a given scope.
 * Returns 0 if no existing records; otherwise max(order) + 1.
 *
 * @param delegate  The Prisma model delegate (e.g. tx.project, tx.workspace)
 * @param where     Filter for scoping (e.g. { organizationId })
 */
export async function getNextOrderValue(
    delegate: { findFirst: (args: any) => Promise<{ order: number } | null> },
    where: Record<string, any>,
): Promise<number> {
    const highest = await delegate.findFirst({
        where,
        orderBy: { order: 'desc' },
        select: { order: true },
    });
    return highest ? highest.order + 1 : 0;
}
