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

// Workspace-level permissions
export const WORKSPACE_PERMISSIONS = {
    MANAGE_MEMBERS: 'workspace:manage_members',
    MANAGE_SETTINGS: 'workspace:manage_settings',
    CREATE_PROJECTS: 'workspace:create_projects',
    VIEW_PROJECTS: 'workspace:view_projects',
} as const;

export type OrgPermission =
    (typeof ORG_PERMISSIONS)[keyof typeof ORG_PERMISSIONS];
export type ProjectPermission =
    (typeof PROJECT_PERMISSIONS)[keyof typeof PROJECT_PERMISSIONS];
export type WorkspacePermission =
    (typeof WORKSPACE_PERMISSIONS)[keyof typeof WORKSPACE_PERMISSIONS];
export type Permission =
    | OrgPermission
    | ProjectPermission
    | WorkspacePermission;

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

// Role-to-permission mappings for workspaces
export const WORKSPACE_ROLE_PERMISSIONS: Record<
    MembershipRole,
    WorkspacePermission[]
> = {
    OWNER: Object.values(WORKSPACE_PERMISSIONS),
    MEMBER: [
        WORKSPACE_PERMISSIONS.VIEW_PROJECTS,
        WORKSPACE_PERMISSIONS.CREATE_PROJECTS,
    ],
    GUEST: [WORKSPACE_PERMISSIONS.VIEW_PROJECTS],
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

/**
 * Check if a workspace membership role has a specific permission
 */
export function workspaceRoleHasPermission(
    role: MembershipRole,
    permission: WorkspacePermission,
): boolean {
    return WORKSPACE_ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/**
 * Get all permissions for a given organization role
 */
export function getOrgPermissions(role: OrganizationRole): OrgPermission[] {
    return ORG_ROLE_PERMISSIONS[role] ?? [];
}

/**
 * Get all permissions for a given project role
 */
export function getProjectPermissions(
    role: MembershipRole,
): ProjectPermission[] {
    return PROJECT_ROLE_PERMISSIONS[role] ?? [];
}

/**
 * Get all permissions for a given workspace role
 */
export function getWorkspacePermissions(
    role: MembershipRole,
): WorkspacePermission[] {
    return WORKSPACE_ROLE_PERMISSIONS[role] ?? [];
}

/**
 * Human-readable labels for permissions (useful for frontend display)
 */
export const PERMISSION_LABELS: Record<Permission, string> = {
    [ORG_PERMISSIONS.MANAGE_MEMBERS]: 'Manage Members',
    [ORG_PERMISSIONS.MANAGE_SETTINGS]: 'Manage Settings',
    [ORG_PERMISSIONS.MANAGE_BILLING]: 'Manage Billing',
    [ORG_PERMISSIONS.VIEW_ANALYTICS]: 'View Analytics',
    [ORG_PERMISSIONS.MANAGE_INTEGRATIONS]: 'Manage Integrations',
    [ORG_PERMISSIONS.VIEW_MEMBERS]: 'View Members',
    [PROJECT_PERMISSIONS.MANAGE_MEMBERS]: 'Manage Members',
    [PROJECT_PERMISSIONS.MANAGE_SETTINGS]: 'Manage Settings',
    [PROJECT_PERMISSIONS.MANAGE_TASKS]: 'Manage Tasks',
    [PROJECT_PERMISSIONS.VIEW_TASKS]: 'View Tasks',
    [PROJECT_PERMISSIONS.MANAGE_DOCUMENTS]: 'Manage Documents',
    [PROJECT_PERMISSIONS.VIEW_DOCUMENTS]: 'View Documents',
    [PROJECT_PERMISSIONS.MANAGE_APPROVALS]: 'Manage Approvals',
    [PROJECT_PERMISSIONS.MANAGE_CUSTOM_FIELDS]: 'Manage Custom Fields',
    [WORKSPACE_PERMISSIONS.MANAGE_MEMBERS]: 'Manage Members',
    [WORKSPACE_PERMISSIONS.MANAGE_SETTINGS]: 'Manage Settings',
    [WORKSPACE_PERMISSIONS.CREATE_PROJECTS]: 'Create Projects',
    [WORKSPACE_PERMISSIONS.VIEW_PROJECTS]: 'View Projects',
};
