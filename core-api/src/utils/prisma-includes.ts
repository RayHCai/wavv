/**
 * Shared Prisma include/select fragments to keep queries
 * consistent across project, task, and workspace services.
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

/**
 * Shared Prisma include block for task queries.
 */
export const TASK_INCLUDE = {
    project: {
        select: {
            id: true,
            description: true,
        },
    },
    section: {
        select: {
            id: true,
            name: true,
        },
    },
    linkedFiles: {
        select: {
            id: true,
            filename: true,
            originalName: true,
            filesize: true,
            mimeType: true,
        },
    },
    customFieldValues: {
        include: {
            customField: {
                select: {
                    id: true,
                    name: true,
                    dataType: true,
                    required: true,
                    order: true,
                    customOptions: true,
                },
            },
        },
    },
} as const;

export const PROJECT_INCLUDE = {
    ...MEMBERSHIP_INCLUDE,
};

export const OWNER_SELECT = {
    id: true,
    firstName: true,
    lastName: true,
    email: true,
};

export const WORKSPACE_PROJECT_INCLUDE = {
    owner: { select: OWNER_SELECT },
    workspaceProjects: {
        include: {
            project: {
                include: {
                    createdBy: { select: OWNER_SELECT },
                    memberships: {
                        include: {
                            user: {
                                select: MEMBERSHIP_USER_SELECT,
                            },
                        },
                    },
                },
            },
        },
        orderBy: { order: 'asc' as const },
    },
};
