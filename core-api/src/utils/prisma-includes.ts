/**
 * Shared Prisma include/select fragments to keep membership queries
 * consistent across project and workspace services.
 */

export const MEMBERSHIP_USER_SELECT = {
    id: true,
    clerkId: true,
    email: true,
    firstName: true,
    lastName: true,
} as const;

export const MEMBERSHIP_INCLUDE = {
    memberships: {
        include: {
            user: {
                select: MEMBERSHIP_USER_SELECT,
            },
        },
    },
} as const;
