import { OrganizationRole, MembershipRole } from '@prisma/client';

// Organization-level permissions
export const ORG_PERMISSIONS = {
    MANAGE_MEMBERS: 'org:manage_members',
    MANAGE_SETTINGS: 'org:manage_settings',
    MANAGE_BILLING: 'org:manage_billing',
    VIEW_ANALYTICS: 'org:view_analytics',
    MANAGE_INTEGRATIONS: 'org:manage_integrations',
    VIEW_MEMBERS: 'org:view_members',
} as const;

// Project-level permissions
export const PROJECT_PERMISSIONS = {
    MANAGE_MEMBERS: 'project:manage_members',
    MANAGE_SETTINGS: 'project:manage_settings',
    MANAGE_TASKS: 'project:manage_tasks',
    VIEW_TASKS: 'project:view_tasks',
    MANAGE_DOCUMENTS: 'project:manage_documents',
    VIEW_DOCUMENTS: 'project:view_documents',
    MANAGE_APPROVALS: 'project:manage_approvals',
    MANAGE_CUSTOM_FIELDS: 'project:manage_custom_fields',
} as const;

export type OrgPermission =
    (typeof ORG_PERMISSIONS)[keyof typeof ORG_PERMISSIONS];
export type ProjectPermission =
    (typeof PROJECT_PERMISSIONS)[keyof typeof PROJECT_PERMISSIONS];

// Role-to-permission mappings for organization
export const ORG_ROLE_PERMISSIONS: Record<OrganizationRole, OrgPermission[]> = {
    ADMIN: Object.values(ORG_PERMISSIONS),
    MEMBER: [ORG_PERMISSIONS.VIEW_ANALYTICS, ORG_PERMISSIONS.VIEW_MEMBERS],
    GUEST: [ORG_PERMISSIONS.VIEW_MEMBERS],
};

// Role-to-permission mappings for projects
export const PROJECT_ROLE_PERMISSIONS: Record<
    MembershipRole,
    ProjectPermission[]
> = {
    OWNER: Object.values(PROJECT_PERMISSIONS),
    MEMBER: [
        PROJECT_PERMISSIONS.MANAGE_TASKS,
        PROJECT_PERMISSIONS.VIEW_TASKS,
        PROJECT_PERMISSIONS.VIEW_DOCUMENTS,
        PROJECT_PERMISSIONS.MANAGE_DOCUMENTS,
    ],
    GUEST: [PROJECT_PERMISSIONS.VIEW_TASKS, PROJECT_PERMISSIONS.VIEW_DOCUMENTS],
};

/**
 * Check if an organization role has a specific permission
 */
export function orgRoleHasPermission(
    role: OrganizationRole,
    permission: OrgPermission,
): boolean {
    return ORG_ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/**
 * Check if a project membership role has a specific permission
 */
export function projectRoleHasPermission(
    role: MembershipRole,
    permission: ProjectPermission,
): boolean {
    return PROJECT_ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}
